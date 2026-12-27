import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as beamWebhookPOST } from "../../routes/api/shop/webhook/beam/+server";
import { POST as stripeWebhookPOST } from "../../routes/api/shop/webhook/stripe/+server";
import { GET as orderStatusGET } from "../../routes/api/shop/order/[orderNumber]/status/+server";
import {
  CHECK_INTERVAL_MS,
  reconcilePendingBeamOrders,
  SWEEP_LOOKBACK_MS,
} from "./beam-reconcile.server";
import { actions as adminOrderActions } from "../../routes/(admin)/admin/shop/orders/[id]/+page.server";
import { resolveProviderForMethod } from "./beam-config.server";
import { registerPaymentProvider } from "./payment";
import { OrderService } from "./order-service";
import { settleBeamPayment } from "./beam-settle.server";
import { POST as payPOST } from "../../routes/api/shop/checkout/pay/+server";
import type { PaymentProvider } from "./payment";

/**
 * End-to-end payments-domain tests against REAL SQLite with the REAL
 * migrations (same harness as checkout-start.integration.node.test.ts):
 *
 *  - Beam refund.* webhook events → adjustments ledger, keyed on the
 *    provider refundId (https://docs.beamcheckout.com/webhook-event-types)
 *  - Stripe checkout.session.completed → markPaid with the
 *    payment_intent id swap
 *  - Per-method provider routing matrix (#160 E-3)
 *  - The admin refund action consuming provider capabilities
 */
const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;

/** Minimal D1Database shim over better-sqlite3, enough for Drizzle's d1 driver. */
function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (/^\s*(select|pragma)/i.test(sql) || /returning/i.test(sql)) {
      const results = stmt.all(...bound);
      return { results, success: true, meta: {} };
    }
    const info = stmt.run(...bound);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async (col?: string) => {
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.run())),
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

const NOW = "2026-08-12T10:00:00.000Z";
const BEAM_WEBHOOK_SECRET = btoa("webhook-key-bytes");
const STRIPE_WEBHOOK_SECRET = "whsec_testsecret";

let sqlite: Database.Database;
let d1: D1Database;

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  d1 = d1Shim(sqlite);
});

/** Env with BOTH providers configured from env vars (no DB secrets). */
function paymentsEnv(overrides: Record<string, unknown> = {}) {
  return {
    DB: d1,
    BEAM_MERCHANT_ID: "merchant-1",
    BEAM_API_KEY: "sk_beam_test",
    BEAM_WEBHOOK_SECRET,
    STRIPE_SECRET_KEY: "sk_test_abc",
    STRIPE_WEBHOOK_SECRET,
    ...overrides,
  };
}

/** ContentProvider stub — webhook fan-out and settings only. */
const contentStub = {
  listWebhooksByEvent: async () => [],
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
} as unknown as import("$lib/server/content/types").ContentProvider;

function seedOrder(
  id: string,
  opts: {
    orderNumber?: string;
    status?: string;
    financialStatus?: string;
    providerName?: string;
    providerChargeId?: string | null;
    totalSatang?: number;
  } = {},
) {
  sqlite
    .prepare(
      `INSERT INTO shop_orders
         (id, order_number, email, status, financial_status, provider_name,
          provider_charge_id, subtotal_satang, total_satang, created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      opts.orderNumber ?? `KP-2026-${id}`,
      opts.status ?? "paid",
      opts.financialStatus ?? "paid",
      opts.providerName ?? "beam",
      opts.providerChargeId === undefined ? "ch_real_1" : opts.providerChargeId,
      opts.totalSatang ?? 25000,
      opts.totalSatang ?? 25000,
      NOW,
      NOW,
    );
}

function adjustmentRows(orderId: string) {
  return sqlite
    .prepare(
      `SELECT id, kind, amount_satang, idempotency_key, provider_refund_id
         FROM shop_order_adjustments WHERE order_id = ?`,
    )
    .all(orderId) as Array<{
    kind: string;
    amount_satang: number;
    idempotency_key: string | null;
    provider_refund_id: string | null;
  }>;
}

function orderRow(orderId: string) {
  return sqlite
    .prepare(
      `SELECT status, financial_status, provider_charge_id, provider_name
         FROM shop_orders WHERE id = ?`,
    )
    .get(orderId) as {
    status: string;
    financial_status: string;
    provider_charge_id: string | null;
    provider_name: string | null;
  };
}

// ─── Signers ────────────────────────────────────────────────

/** Beam's documented scheme: base64 HMAC with the base64-DECODED key. */
async function beamSign(body: string): Promise<string> {
  const keyBytes = Uint8Array.from(atob(BEAM_WEBHOOK_SECRET), (c) =>
    c.charCodeAt(0),
  );
  const key = await crypto.subtle.importKey(
    "raw",
    keyBytes,
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(body),
  );
  return btoa(
    Array.from(new Uint8Array(sig), (b) => String.fromCharCode(b)).join(""),
  );
}

/** Stripe's v1 scheme: hex HMAC over `${t}.${body}`. */
async function stripeSignHeader(body: string, t?: number): Promise<string> {
  const ts = t ?? Math.floor(Date.now() / 1000);
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    "raw",
    enc.encode(STRIPE_WEBHOOK_SECRET),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign(
    "HMAC",
    key,
    enc.encode(`${ts}.${body}`),
  );
  const hex = Array.from(new Uint8Array(sig), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `t=${ts},v1=${hex}`;
}

async function postBeamWebhook(body: string, eventName?: string) {
  const url = new URL("http://localhost/api/shop/webhook/beam");
  const request = new Request(url, {
    method: "POST",
    body,
    headers: {
      "x-beam-signature": await beamSign(body),
      // Absent header simulates a proxy dropping X-Beam-Event.
      ...(eventName === undefined ? {} : { "x-beam-event": eventName }),
    },
  });
  return beamWebhookPOST({
    request,
    url,
    platform: { env: paymentsEnv() },
    locals: { content: contentStub },
  } as unknown as Parameters<typeof beamWebhookPOST>[0]);
}

async function postStripeWebhook(body: string, signature?: string) {
  const url = new URL("http://localhost/api/shop/webhook/stripe");
  const request = new Request(url, {
    method: "POST",
    body,
    headers: {
      "stripe-signature": signature ?? (await stripeSignHeader(body)),
    },
  });
  return stripeWebhookPOST({
    request,
    url,
    platform: { env: paymentsEnv() },
    locals: { content: contentStub },
  } as unknown as Parameters<typeof stripeWebhookPOST>[0]);
}

// ─── Beam refund events ─────────────────────────────────────

describe("Beam refund.* webhook events", () => {
  const refundEvent = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      refundId: "rf_1",
      chargeId: "ch_real_1",
      referenceId: "KP-2026-ord-1",
      amount: 25000,
      currency: "THB",
      status: "SUCCEEDED",
      refundReason: "Customer requested refund",
      ...over,
    });

  it("records a full refund keyed beam:refund:<refundId>", async () => {
    seedOrder("ord-1");
    const res = await postBeamWebhook(refundEvent(), "refund.succeeded");
    expect(res.status).toBe(200);

    const rows = adjustmentRows("ord-1");
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_satang).toBe(-25000);
    expect(rows[0].kind).toBe("refund_full");
    expect(rows[0].idempotency_key).toBe("beam:refund:rf_1");
    expect(rows[0].provider_refund_id).toBe("rf_1");
    expect(orderRow("ord-1").financial_status).toBe("refunded");
  });

  it("is idempotent under Beam's at-least-once retries", async () => {
    seedOrder("ord-1");
    await postBeamWebhook(refundEvent(), "refund.succeeded");
    const replay = await postBeamWebhook(refundEvent(), "refund.succeeded");
    expect(replay.status).toBe(200);
    expect(adjustmentRows("ord-1")).toHaveLength(1);
  });

  it("records a PARTIAL refund from the event amount (card charges)", async () => {
    seedOrder("ord-1");
    await postBeamWebhook(refundEvent({ amount: 10000 }), "refund.succeeded");
    const rows = adjustmentRows("ord-1");
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_satang).toBe(-10000);
    expect(rows[0].kind).toBe("refund_partial");
    expect(orderRow("ord-1").financial_status).toBe("partially_refunded");
  });

  it("does NOT record refund.failed — the ledger holds settled money only", async () => {
    seedOrder("ord-1");
    const res = await postBeamWebhook(
      refundEvent({ status: "FAILED", failureCode: "x" }),
      "refund.failed",
    );
    expect(res.status).toBe(200);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
    expect(orderRow("ord-1").financial_status).toBe("paid");
  });

  it("never misreads refund.succeeded as a payment", async () => {
    // The refund payload's status is SUCCEEDED — without the event-name
    // branch it would fall into the charge switch and call markPaid.
    seedOrder("ord-1", { status: "paid", financialStatus: "paid" });
    await postBeamWebhook(refundEvent(), "refund.succeeded");
    // provider_charge_id must NOT have been overwritten by a markPaid.
    expect(orderRow("ord-1").financial_status).toBe("refunded");
    expect(orderRow("ord-1").status).not.toBe("paid");
  });

  it("routes a refund body to the refund path even WITHOUT the X-Beam-Event header", async () => {
    // Audit F4: keyed solely off the header, a proxy-stripped
    // refund.succeeded (body status SUCCEEDED) would fall into the
    // charge switch → markPaid (CAS no-op) and the refund would be
    // silently lost. The refundId in the body is a refund payload's
    // fingerprint — belt and braces.
    seedOrder("ord-1");
    const res = await postBeamWebhook(refundEvent(), undefined);
    expect(res.status).toBe(200);
    const rows = adjustmentRows("ord-1");
    expect(rows).toHaveLength(1);
    expect(rows[0].idempotency_key).toBe("beam:refund:rf_1");
    expect(orderRow("ord-1").financial_status).toBe("refunded");
  });

  // ── Audit F3: headerless refund must never be read as a payment ──
  it("routes a headerless refund body with an EMPTY refundId via refundReason (audit F3)", async () => {
    // The pre-fix guard was `eventType.startsWith("refund.") ||
    // providerRefundId`. With the X-Beam-Event header dropped by a
    // proxy AND refundId an empty string (optional + unvalidated on
    // BeamWebhookBody, so "" is falsy), BOTH disjuncts were false: the
    // body's status "SUCCEEDED" fell into `case "succeeded"` → markPaid.
    // On this already-paid order the CAS no-ops, so the customer isn't
    // harmed — but the refund was SILENTLY SWALLOWED and Beam got a 200,
    // so it never retried. `refundReason` fingerprints it as a refund.
    seedOrder("ord-1");
    const res = await postBeamWebhook(refundEvent({ refundId: "" }), undefined);
    // No usable refundId → the route refuses to key the ledger and asks
    // for redelivery (audit F5) rather than mis-recording. The critical
    // assertion is that it did NOT silently 200 as a payment.
    expect(res.status).toBe(503);
    expect(orderRow("ord-1").financial_status).toBe("paid");
    expect(adjustmentRows("ord-1")).toHaveLength(0);
  });

  it("does NOT mark a PENDING order paid off a headerless refund body (audit F3)", async () => {
    // The dangerous half of F3: on a pending order the same fall-through
    // reached markPaid with no CAS to save it, marking the order PAID
    // off a REFUND event.
    seedOrder("ord-1", { status: "pending", financialStatus: "pending" });
    const res = await postBeamWebhook(refundEvent({ refundId: "" }), undefined);
    expect(res.status).toBe(503);
    // The order must still be pending — never paid off a refund.
    expect(orderRow("ord-1").financial_status).toBe("pending");
    expect(orderRow("ord-1").status).toBe("pending");
  });

  it("503s rather than guessing when the header is absent and the body has no refund fingerprint (audit F3)", async () => {
    // A genuinely ambiguous body: no header, no refundId, no
    // refundReason, no refund-ish status. We cannot tell a payment from
    // a refund, and guessing "payment" is what caused F3. 503 makes Beam
    // redeliver (with headers) instead of us silently mis-routing money.
    seedOrder("ord-1", { status: "pending", financialStatus: "pending" });
    const res = await postBeamWebhook(
      JSON.stringify({
        chargeId: "ch_real_1",
        referenceId: "KP-2026-ord-1",
        status: "SUCCEEDED",
        amount: 25000,
        currency: "THB",
      }),
      undefined,
    );
    expect(res.status).toBe(503);
    expect(orderRow("ord-1").financial_status).toBe("pending");
  });

  it("still marks paid on a normal charge.succeeded WITH the header (no regression)", async () => {
    seedOrder("ord-1", { status: "pending", financialStatus: "pending" });
    const res = await postBeamWebhook(
      JSON.stringify({
        chargeId: "ch_real_1",
        referenceId: "KP-2026-ord-1",
        status: "SUCCEEDED",
        amount: 25000,
        currency: "THB",
      }),
      "charge.succeeded",
    );
    expect(res.status).toBe(200);
    expect(orderRow("ord-1").financial_status).toBe("paid");
  });

  // ── Audit F5: Beam refund key must not collapse distinct refunds ──
  it("503s instead of collapsing two partial refunds onto a charge-id key (audit F5)", async () => {
    // Pre-fix, a refund event without a refundId keyed
    // `beam:refund:<providerChargeId>` — CONSTANT per order. A first
    // partial refund recorded fine; a SECOND genuine partial refund of a
    // different amount reused that key, tripped recordRefund's
    // fingerprint check, threw ShopValidationError, was caught + logged
    // + 200'd, and was PERMANENTLY LOST (Beam never retries a 200).
    // Beam has no per-event id to substitute, so we fail retryably.
    seedOrder("ord-1");
    const first = await postBeamWebhook(
      refundEvent({ refundId: undefined, amount: 10000 }),
      "refund.succeeded",
    );
    expect(first.status).toBe(503);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
  });

  it("records two DISTINCT partial refunds when each carries its own refundId", async () => {
    // The happy path the key fix protects: distinct refundIds → distinct
    // keys → both refunds land in the ledger.
    seedOrder("ord-1");
    await postBeamWebhook(
      refundEvent({ refundId: "rf_a", amount: 10000 }),
      "refund.succeeded",
    );
    await postBeamWebhook(
      refundEvent({ refundId: "rf_b", amount: 5000 }),
      "refund.succeeded",
    );
    const rows = adjustmentRows("ord-1");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.idempotency_key).sort()).toEqual([
      "beam:refund:rf_a",
      "beam:refund:rf_b",
    ]);
    // 15,000 of 25,000 refunded — still partial.
    expect(orderRow("ord-1").financial_status).toBe("partially_refunded");
  });

  it("dedupes the echo of an admin-initiated refund by providerRefundId", async () => {
    seedOrder("ord-1");
    // Admin already recorded this refund under its form-nonce key,
    // persisting the provider refund id Beam now echoes back.
    sqlite
      .prepare(
        `INSERT INTO shop_order_adjustments
           (id, order_id, kind, amount_satang, idempotency_key,
            provider_refund_id, created_at)
         VALUES ('adm-1', 'ord-1', 'refund_partial', -10000, 'nonce-1', 'rf_1', ?)`,
      )
      .run(NOW);
    const res = await postBeamWebhook(
      refundEvent({ amount: 10000 }),
      "refund.succeeded",
    );
    expect(res.status).toBe(200);
    // Still exactly one row — the webhook echo recorded nothing new.
    expect(adjustmentRows("ord-1")).toHaveLength(1);
  });
});

// ─── Stripe webhook ─────────────────────────────────────────

describe("Stripe checkout.session.completed webhook", () => {
  const completed = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_test_1",
          payment_intent: "pi_123",
          client_reference_id: "KP-2026-ord-s1",
          amount_total: 25000,
          payment_status: "paid",
          ...over,
        },
      },
    });

  it("marks the order paid and swaps in the payment_intent id", async () => {
    seedOrder("ord-s1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "stripe",
      providerChargeId: "cs_test_1", // what checkout stored
    });
    const res = await postStripeWebhook(completed());
    expect(res.status).toBe(200);
    const row = orderRow("ord-s1");
    expect(row.financial_status).toBe("paid");
    // Refunds need pi_..., not cs_... — same id swap Beam does.
    expect(row.provider_charge_id).toBe("pi_123");
  });

  it("joins via client_reference_id when the stored session id differs", async () => {
    // Mirrors Beam's referenceId fallback: the order number is the
    // pre-payment join key.
    seedOrder("ord-s1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "stripe",
      providerChargeId: null,
    });
    const res = await postStripeWebhook(completed());
    expect(res.status).toBe(200);
    expect(orderRow("ord-s1").financial_status).toBe("paid");
  });

  it("rejects a stale signature (replay window)", async () => {
    seedOrder("ord-s1", { status: "pending", financialStatus: "pending" });
    const body = completed();
    const res = await postStripeWebhook(
      body,
      await stripeSignHeader(body, Math.floor(Date.now() / 1000) - 600),
    );
    expect(res.status).toBe(400);
    expect(orderRow("ord-s1").financial_status).toBe("pending");
  });

  it("acknowledges checkout.session.expired without cancelling", async () => {
    seedOrder("ord-s1", { status: "pending", financialStatus: "pending" });
    const body = JSON.stringify({
      type: "checkout.session.expired",
      data: {
        object: { id: "cs_test_1", client_reference_id: "KP-2026-ord-s1" },
      },
    });
    const res = await postStripeWebhook(body);
    expect(res.status).toBe(200);
    // Order untouched — the customer can mint a fresh session.
    expect(orderRow("ord-s1").status).toBe("pending");
  });

  it("503s (so Stripe retries) when the order is not findable yet", async () => {
    const res = await postStripeWebhook(completed());
    expect(res.status).toBe(503);
  });
});

// ─── Crossed-provider settlement (audit F1) ─────────────────

describe("the settling provider re-stamps providerName", () => {
  it("Stripe settling an order re-stamped 'beam' flips it back to stripe", async () => {
    // Sequence: card → Stripe session minted; customer retries with
    // promptpay → pay route re-stamps beam; then completes the STILL
    // OPEN Stripe session. providerName must follow the money, or the
    // admin refund dispatches this Stripe payment_intent to Beam.
    seedOrder("ord-s1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "beam", // the promptpay retry's re-stamp
      providerChargeId: "ch_beam_qr_1", // Beam QR charge id
    });
    const res = await postStripeWebhook(
      JSON.stringify({
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_test_1",
            payment_intent: "pi_123",
            client_reference_id: "KP-2026-ord-s1",
            payment_status: "paid",
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    const row = orderRow("ord-s1");
    expect(row.financial_status).toBe("paid");
    expect(row.provider_charge_id).toBe("pi_123");
    expect(row.provider_name).toBe("stripe");
  });

  it("Beam settling an order stamped 'stripe' flips it back to beam", async () => {
    // Mirror image: Stripe session minted (providerName=stripe), but
    // the customer pays the Beam QR that was created first.
    seedOrder("ord-x1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "stripe",
      providerChargeId: "cs_test_9",
    });
    const res = await postBeamWebhook(
      JSON.stringify({
        chargeId: "ch_real_9",
        referenceId: "KP-2026-ord-x1",
        status: "SUCCEEDED",
        amount: 25000,
        currency: "THB",
      }),
      "charge.succeeded",
    );
    expect(res.status).toBe(200);
    const row = orderRow("ord-x1");
    expect(row.financial_status).toBe("paid");
    expect(row.provider_charge_id).toBe("ch_real_9");
    expect(row.provider_name).toBe("beam");
  });
});

// ─── Stripe charge.refunded (audit F2) ──────────────────────

describe("Stripe charge.refunded webhook", () => {
  const chargeRefunded = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      type: "charge.refunded",
      data: {
        object: {
          id: "ch_1",
          payment_intent: "pi_123",
          amount_refunded: 10000,
          refunds: { data: [{ id: "re_1", amount: 10000 }] },
          ...over,
        },
      },
    });

  function seedStripePaidOrder() {
    seedOrder("ord-s1", {
      providerName: "stripe",
      providerChargeId: "pi_123", // markPaid already swapped it in
    });
  }

  it("records a dashboard refund keyed stripe:refund:<re_id>", async () => {
    seedStripePaidOrder();
    const res = await postStripeWebhook(chargeRefunded());
    expect(res.status).toBe(200);
    const rows = adjustmentRows("ord-s1");
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_satang).toBe(-10000);
    expect(rows[0].kind).toBe("refund_partial");
    expect(rows[0].idempotency_key).toBe("stripe:refund:re_1");
    expect(rows[0].provider_refund_id).toBe("re_1");
    expect(orderRow("ord-s1").financial_status).toBe("partially_refunded");
  });

  it("is idempotent under Stripe's at-least-once retries", async () => {
    seedStripePaidOrder();
    await postStripeWebhook(chargeRefunded());
    const replay = await postStripeWebhook(chargeRefunded());
    expect(replay.status).toBe(200);
    expect(adjustmentRows("ord-s1")).toHaveLength(1);
  });

  it("dedupes the echo of an admin-initiated refund by provider_refund_id", async () => {
    seedStripePaidOrder();
    sqlite
      .prepare(
        `INSERT INTO shop_order_adjustments
           (id, order_id, kind, amount_satang, idempotency_key,
            provider_refund_id, created_at)
         VALUES ('adm-1', 'ord-s1', 'refund_partial', -10000, 'nonce-1', 're_1', ?)`,
      )
      .run(NOW);
    const res = await postStripeWebhook(chargeRefunded());
    expect(res.status).toBe(200);
    expect(adjustmentRows("ord-s1")).toHaveLength(1);
  });

  it("falls back to the cumulative amount_refunded delta when the refunds list is absent", async () => {
    // Newer Stripe API versions omit `refunds` from the charge object.
    seedStripePaidOrder();
    const res = await postStripeWebhook(
      chargeRefunded({ amount_refunded: 5000, refunds: undefined }),
    );
    expect(res.status).toBe(200);
    const rows = adjustmentRows("ord-s1");
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_satang).toBe(-5000);
    // No re_ id available — keyed by the charge id instead.
    expect(rows[0].idempotency_key).toBe("stripe:refund:pi_123");
  });

  it("records a FULL refund and flips the financial axis", async () => {
    seedStripePaidOrder();
    await postStripeWebhook(
      chargeRefunded({
        amount_refunded: 25000,
        refunds: { data: [{ id: "re_full", amount: 25000 }] },
      }),
    );
    const rows = adjustmentRows("ord-s1");
    expect(rows[0].kind).toBe("refund_full");
    expect(orderRow("ord-s1").financial_status).toBe("refunded");
  });

  it("acknowledges (200) a refund for an unknown order — retrying can never match", async () => {
    const res = await postStripeWebhook(chargeRefunded());
    expect(res.status).toBe(200);
  });

  // ── Audit F4: cumulative delta vs a MIXED ledger ────────────
  it("does not under-book when the ledger holds a NON-Stripe refund (audit F4)", async () => {
    // The audit's worked example. Order 10,000 satang. An admin books a
    // 2,000 goodwill refund OUTSIDE Stripe (POS/manual — provider_refund_id
    // is not an re_ id). Then a 3,000 Stripe dashboard refund fires
    // charge.refunded with amount_refunded:3000 (cumulative AT STRIPE
    // ONLY) and no refunds list.
    //
    // Pre-fix: recordedSoFar = totalSatang - remaining = the WHOLE
    // ledger's refund sum = 2,000 → delta = 3000 - 2000 = 1,000 → the
    // ledger booked 1,000 instead of 3,000, under-booking by 2,000
    // satang, silently and permanently.
    //
    // Post-fix: only re_-prefixed rows count toward the Stripe sum, so
    // stripeRecordedSoFar = 0 → delta = 3,000. Correct.
    seedOrder("ord-s1", {
      providerName: "stripe",
      providerChargeId: "pi_123",
      totalSatang: 10000,
    });
    sqlite
      .prepare(
        `INSERT INTO shop_order_adjustments
           (id, order_id, kind, amount_satang, idempotency_key,
            provider_refund_id, created_at)
         VALUES ('pos-1', 'ord-s1', 'refund_partial', -2000, 'tonbab-pos-1',
                 'tonbab_rf_9', ?)`,
      )
      .run(NOW);

    const res = await postStripeWebhook(
      JSON.stringify({
        id: "evt_stripe_1",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            payment_intent: "pi_123",
            amount_refunded: 3000,
            // Newer API version — no refunds list, so the route must
            // use the cumulative-delta fallback.
          },
        },
      }),
    );
    expect(res.status).toBe(200);

    const stripeRow = adjustmentRows("ord-s1").find(
      (r) => r.idempotency_key !== "tonbab-pos-1",
    );
    // The Stripe refund must book its FULL 3,000 — not 1,000.
    expect(stripeRow?.amount_satang).toBe(-3000);
    // Ledger total = 2,000 POS + 3,000 Stripe = 5,000 of 10,000.
    const total = adjustmentRows("ord-s1").reduce(
      (s, r) => s + Math.abs(r.amount_satang),
      0,
    );
    expect(total).toBe(5000);
  });

  it("still subtracts PRIOR STRIPE refunds from the cumulative amount (no regression)", async () => {
    // The delta logic must keep working for genuinely Stripe-attributed
    // prior refunds: a first 4,000 re_ refund, then amount_refunded
    // climbs to 6,000 → the new event books only the 2,000 delta.
    seedOrder("ord-s1", {
      providerName: "stripe",
      providerChargeId: "pi_123",
      totalSatang: 10000,
    });
    sqlite
      .prepare(
        `INSERT INTO shop_order_adjustments
           (id, order_id, kind, amount_satang, idempotency_key,
            provider_refund_id, created_at)
         VALUES ('s-1', 'ord-s1', 'refund_partial', -4000, 'stripe:refund:re_1',
                 're_1', ?)`,
      )
      .run(NOW);

    const res = await postStripeWebhook(
      JSON.stringify({
        id: "evt_stripe_2",
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            payment_intent: "pi_123",
            amount_refunded: 6000,
          },
        },
      }),
    );
    expect(res.status).toBe(200);
    const newRow = adjustmentRows("ord-s1").find(
      (r) => r.idempotency_key !== "stripe:refund:re_1",
    );
    expect(newRow?.amount_satang).toBe(-2000);
  });

  // ── Audit F5: Stripe refund key must vary per event ─────────
  it("records TWO partial dashboard refunds that carry no re_ id (audit F5)", async () => {
    // Pre-fix both events keyed `stripe:refund:pi_123` (the order's
    // charge id, constant). The first recorded; the SECOND, with a
    // different amount, hit recordRefund's fingerprint check, threw
    // ShopValidationError, was caught + logged + 200'd — permanently
    // lost, and Stripe never retries a 200.
    //
    // Post-fix each event keys on Stripe's unique envelope id (evt_...),
    // so both are recorded; a genuine redelivery reuses its evt id and
    // still dedupes.
    seedOrder("ord-s1", {
      providerName: "stripe",
      providerChargeId: "pi_123",
      totalSatang: 10000,
    });
    const refundNoList = (eventId: string, cumulative: number) =>
      JSON.stringify({
        id: eventId,
        type: "charge.refunded",
        data: {
          object: {
            id: "ch_1",
            payment_intent: "pi_123",
            amount_refunded: cumulative,
          },
        },
      });

    await postStripeWebhook(refundNoList("evt_1", 3000));
    await postStripeWebhook(refundNoList("evt_2", 5000));

    const rows = adjustmentRows("ord-s1");
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.idempotency_key).sort()).toEqual([
      "stripe:refund:evt:evt_1",
      "stripe:refund:evt:evt_2",
    ]);
    // 3,000 then a 2,000 delta = 5,000 booked, matching the cumulative.
    expect(rows.map((r) => r.amount_satang).sort((a, b) => a - b)).toEqual([
      -3000, -2000,
    ]);
  });

  it("still dedupes a REDELIVERY of the same event id", async () => {
    // Keying on the event id must not break at-least-once idempotency:
    // Stripe reuses the evt id when it redelivers.
    seedOrder("ord-s1", {
      providerName: "stripe",
      providerChargeId: "pi_123",
      totalSatang: 10000,
    });
    const body = JSON.stringify({
      id: "evt_same",
      type: "charge.refunded",
      data: {
        object: { id: "ch_1", payment_intent: "pi_123", amount_refunded: 3000 },
      },
    });
    await postStripeWebhook(body);
    const replay = await postStripeWebhook(body);
    expect(replay.status).toBe(200);
    expect(adjustmentRows("ord-s1")).toHaveLength(1);
  });
});

// ─── Routing matrix ─────────────────────────────────────────

describe("resolveProviderForMethod routing matrix (#160 E-3)", () => {
  it("routes 'card' to Stripe when its keys are configured", async () => {
    const p = await resolveProviderForMethod(paymentsEnv(), "card");
    expect(p?.name).toBe("stripe");
  });

  it("falls back to Beam for 'card' when Stripe is unconfigured", async () => {
    // Preserves pre-Stripe behaviour: the Beam hosted link serves card.
    const p = await resolveProviderForMethod(
      paymentsEnv({
        STRIPE_SECRET_KEY: undefined,
        STRIPE_WEBHOOK_SECRET: undefined,
      }),
      "card",
    );
    expect(p?.name).toBe("beam");
  });

  it("routes 'promptpay' to Beam even with Stripe configured", async () => {
    const p = await resolveProviderForMethod(paymentsEnv(), "promptpay");
    expect(p?.name).toBe("beam");
  });

  it("defaults to Beam when no method is given", async () => {
    const p = await resolveProviderForMethod(paymentsEnv(), undefined);
    expect(p?.name).toBe("beam");
  });

  it("returns null when nothing is configured", async () => {
    // No provider env vars and no BETTER_AUTH_SECRET → no DB secrets
    // either. Checkout surfaces its purposeful 503.
    const p = await resolveProviderForMethod({ DB: d1 }, "card");
    expect(p).toBeNull();
  });
});

// ─── Admin refund action × capabilities ─────────────────────

describe("admin refund action consumes provider capabilities", () => {
  function fakeProvider(partialRefunds: boolean): PaymentProvider {
    return {
      name: "fakepay",
      capabilities: { partialRefunds },
      createCharge: async () => ({ ok: true, providerChargeId: "x" }),
      refund: async () => ({ ok: true, providerRefundId: "rf_fake" }),
      verifyWebhook: () => ({
        ok: false,
        code: "NOPE",
        message: "not used here",
      }),
    };
  }

  async function runRefund(amountBaht: string, kind: string) {
    const fd = new FormData();
    fd.set("amount", amountBaht);
    fd.set("kind", kind);
    fd.set("idempotencyKey", "test-nonce-1");
    const url = new URL("http://localhost/admin/shop/orders/ord-1");
    return adminOrderActions.refund({
      request: new Request(url, { method: "POST", body: fd }),
      url,
      params: { id: "ord-1" },
      platform: { env: paymentsEnv() },
      locals: {
        user: { id: "admin-1", email: "admin@example.com", role: "admin" },
        content: contentStub,
      },
    } as unknown as Parameters<typeof adminOrderActions.refund>[0]);
  }

  it("refuses a partial refund when capabilities.partialRefunds is false", async () => {
    registerPaymentProvider(fakeProvider(false));
    seedOrder("ord-1", { providerName: "fakepay" });
    const result = (await runRefund("100", "refund_partial")) as {
      status?: number;
      data?: { error?: string };
    };
    expect(result.status).toBe(400);
    expect(result.data?.error).toMatch(/does not support partial refunds/);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
  });

  it("still allows a FULL refund on the same provider", async () => {
    registerPaymentProvider(fakeProvider(false));
    seedOrder("ord-1", { providerName: "fakepay" });
    const result = (await runRefund("", "refund_full")) as {
      success?: boolean;
    };
    expect(result.success).toBe(true);
    const rows = adjustmentRows("ord-1");
    expect(rows).toHaveLength(1);
    expect(rows[0].amount_satang).toBe(-25000);
  });

  it("allows partial refunds when the provider declares support", async () => {
    registerPaymentProvider(fakeProvider(true));
    seedOrder("ord-1", { providerName: "fakepay" });
    const result = (await runRefund("100", "refund_partial")) as {
      success?: boolean;
    };
    expect(result.success).toBe(true);
    expect(adjustmentRows("ord-1")[0].amount_satang).toBe(-10000);
  });
});

// ─── v4.6.0: Beam payment webhooks (bactrack.in.th findings) ──

describe("Beam payment webhooks (v4.6.0)", () => {
  const pending = (id: string, providerChargeId: string | null = null) =>
    seedOrder(id, {
      orderNumber: `KP-2026-${id}`,
      status: "pending",
      financialStatus: "pending",
      providerChargeId,
      totalSatang: 25000,
    });

  const purchaseEvents = () =>
    (
      sqlite
        .prepare(`SELECT count(*) AS n FROM events WHERE name = 'purchase'`)
        .get() as { n: number }
    ).n;

  it("a failed charge leaves the order payable, and a later success settles it", async () => {
    pending("f1", "ch_first");
    const failed = JSON.stringify({
      chargeId: "ch_first",
      referenceId: "KP-2026-f1",
      status: "FAILED",
      failureCode: "card_declined",
    });
    expect((await postBeamWebhook(failed, "charge.failed")).status).toBe(200);
    // Before v4.6.0 this cancelled the order — and markPaid then ignored
    // the retry's payment: customer charged, order cancelled.
    expect(orderRow("f1").status).toBe("pending");

    const ok = JSON.stringify({
      chargeId: "ch_retry",
      referenceId: "KP-2026-f1",
      status: "SUCCEEDED",
      amount: 25000,
      currency: "THB",
    });
    expect((await postBeamWebhook(ok, "charge.succeeded")).status).toBe(200);
    expect(orderRow("f1")).toMatchObject({
      status: "paid",
      provider_charge_id: "ch_retry",
    });
  });

  it("an EXPIRED / CANCELLED charge is a dead attempt: order stays payable, a later success settles it", async () => {
    pending("x1", "ch_x1");
    for (const status of ["EXPIRED", "CANCELLED", "CANCELED"]) {
      const dead = JSON.stringify({
        chargeId: "ch_x1",
        referenceId: "KP-2026-x1",
        status,
      });
      const res = await postBeamWebhook(dead, "charge.expired");
      expect(res.status).toBe(200);
      expect(orderRow("x1")).toMatchObject({
        status: "pending",
        financial_status: "pending",
      });
    }
    const ok = JSON.stringify({
      chargeId: "ch_x1_retry",
      referenceId: "KP-2026-x1",
      status: "SUCCEEDED",
      amount: 25000,
      currency: "THB",
    });
    expect((await postBeamWebhook(ok, "charge.succeeded")).status).toBe(200);
    expect(orderRow("x1")).toMatchObject({
      status: "paid",
      provider_charge_id: "ch_x1_retry",
    });
  });

  it("a dead attempt for an unknown order, or without X-Beam-Event, is acknowledged (no retry storm)", async () => {
    const unknown = JSON.stringify({
      chargeId: "ch_nobody",
      referenceId: "KP-2026-nobody",
      status: "EXPIRED",
    });
    const res = await postBeamWebhook(unknown, "charge.expired");
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ ok: true, matched: false });

    pending("x2", "ch_x2");
    const headerless = JSON.stringify({
      chargeId: "ch_x2",
      referenceId: "KP-2026-x2",
      status: "FAILED",
    });
    expect((await postBeamWebhook(headerless)).status).toBe(200);
    expect(orderRow("x2").status).toBe("pending");
  });

  it("payment_link.paid (card / hosted page) settles the order", async () => {
    pending("l1", "plink_1");
    const body = JSON.stringify({
      paymentLinkId: "plink_1",
      status: "PAID",
      order: { netAmount: 25000, currency: "THB", referenceId: "KP-2026-l1" },
    });
    expect((await postBeamWebhook(body, "payment_link.paid")).status).toBe(200);
    // No charge id on this event — the stored link id is kept.
    expect(orderRow("l1")).toMatchObject({
      status: "paid",
      provider_charge_id: "plink_1",
    });
  });

  it("refuses to settle when the paid amount differs from the order total", async () => {
    pending("a1");
    const body = JSON.stringify({
      chargeId: "ch_a1",
      referenceId: "KP-2026-a1",
      status: "SUCCEEDED",
      amount: 100,
    });
    const res = await postBeamWebhook(body, "charge.succeeded");
    // 200 so Beam stops retrying a payload that can never match.
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ settled: false });
    expect(orderRow("a1").status).toBe("pending");
  });

  it("a redelivered success records one purchase event, not two", async () => {
    pending("d1");
    const body = JSON.stringify({
      chargeId: "ch_d1",
      referenceId: "KP-2026-d1",
      status: "SUCCEEDED",
      amount: 25000,
    });
    const before = purchaseEvents();
    await postBeamWebhook(body, "charge.succeeded");
    await postBeamWebhook(body, "charge.succeeded");
    expect(orderRow("d1").status).toBe("paid");
    expect(purchaseEvents() - before).toBe(1);
  });
});

// ─── v4.6.0: confirm payment by asking Beam (#218) ──────────

describe("status check and sweep reconcile with Beam (#218)", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Beam's GET /charges/{id}: a fixed reply, every call recorded. */
  function beamCharge(body: Record<string, unknown>) {
    const spy = vi.fn(async (_url: string) => ({
      ok: true,
      status: 200,
      json: async () => body,
      text: async () => JSON.stringify(body),
    }));
    vi.stubGlobal("fetch", spy);
    return spy;
  }

  const pending = (id: string) =>
    seedOrder(id, {
      orderNumber: `KP-2026-${id}`,
      status: "pending",
      financialStatus: "pending",
      providerChargeId: `ch_${id}`,
      totalSatang: 25000,
    });

  const noCookies = {
    get: () => undefined,
    set: () => {},
  } as unknown as import("@sveltejs/kit").Cookies;

  async function poll(orderNumber: string, email?: string) {
    const url = new URL(
      `http://localhost/api/shop/order/${orderNumber}/status`,
    );
    const res = await orderStatusGET({
      params: { orderNumber },
      platform: { env: paymentsEnv() },
      locals: { content: contentStub, user: null },
      url,
      request: new Request(url, {
        headers: email ? { "x-order-email": email } : {},
      }),
      cookies: noCookies,
    } as unknown as Parameters<typeof orderStatusGET>[0]);
    return (await res.json()) as {
      ok: boolean;
      status?: string;
      charge?: string;
    };
  }

  const succeeded = (id: string, amount = 25000) => ({
    chargeId: `ch_${id}`,
    status: "SUCCEEDED",
    amount,
    referenceId: `KP-2026-${id}`,
  });

  it("settles a paid order for a viewer — no webhook needed", async () => {
    pending("r1");
    const spy = beamCharge(succeeded("r1"));
    expect(await poll("KP-2026-r1", "buyer@example.com")).toEqual({
      ok: true,
      status: "paid",
    });
    expect(String(spy.mock.calls[0][0])).toMatch(/\/api\/v1\/charges\/ch_r1$/);
    expect(orderRow("r1").status).toBe("paid");
  });

  it("a stranger polling gets the stored status and causes no Beam call", async () => {
    pending("r2");
    const spy = beamCharge(succeeded("r2"));
    expect(await poll("KP-2026-r2")).toEqual({ ok: true, status: "pending" });
    expect(await poll("KP-2026-r2", "someone@else.com")).toEqual({
      ok: true,
      status: "pending",
    });
    expect(spy).not.toHaveBeenCalled();
    expect(orderRow("r2").status).toBe("pending");
  });

  it("reports a failed charge without cancelling the order", async () => {
    pending("r3");
    beamCharge({ chargeId: "ch_r3", status: "FAILED" });
    expect(await poll("KP-2026-r3", "buyer@example.com")).toEqual({
      ok: true,
      status: "pending",
      charge: "failed",
    });
    expect(orderRow("r3").status).toBe("pending");
  });

  it("reports an EXPIRED / CANCELLED charge as failed and leaves the order payable", async () => {
    for (const [id, status] of [
      ["r3e", "EXPIRED"],
      ["r3c", "CANCELLED"],
    ] as const) {
      pending(id);
      beamCharge({ chargeId: `ch_${id}`, status });
      expect(await poll(`KP-2026-${id}`, "buyer@example.com")).toEqual({
        ok: true,
        status: "pending",
        charge: "failed",
      });
      expect(orderRow(id)).toMatchObject({
        status: "pending",
        financial_status: "pending",
      });
    }
  });

  it("a transient 502 on the status lookup is retried once and still settles", async () => {
    pending("r6");
    let calls = 0;
    const paidBody = succeeded("r6");
    const spy = vi.fn(
      async (
        _url: string,
      ): Promise<{
        ok: boolean;
        status: number;
        json: () => Promise<unknown>;
        text: () => Promise<string>;
      }> => {
        calls++;
        const first = calls === 1;
        return {
          ok: !first,
          status: first ? 502 : 200,
          json: async () => (first ? null : paidBody),
          text: async () =>
            first ? "<html>bad gateway</html>" : JSON.stringify(paidBody),
        };
      },
    );
    vi.stubGlobal("fetch", spy);
    expect(await poll("KP-2026-r6", "buyer@example.com")).toEqual({
      ok: true,
      status: "paid",
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(orderRow("r6").status).toBe("paid");
  });

  it("refuses to settle when Beam's amount doesn't match the order", async () => {
    pending("r4");
    beamCharge(succeeded("r4", 100));
    expect((await poll("KP-2026-r4", "buyer@example.com")).status).toBe(
      "pending",
    );
    expect(orderRow("r4").status).toBe("pending");
  });

  it("asks Beam at most once per order per interval", async () => {
    pending("r5");
    const spy = beamCharge({ chargeId: "ch_r5", status: "PENDING" });
    await poll("KP-2026-r5", "buyer@example.com");
    await poll("KP-2026-r5", "buyer@example.com");
    await poll("KP-2026-r5", "buyer@example.com");
    expect(spy).toHaveBeenCalledTimes(1);
    expect(CHECK_INTERVAL_MS).toBeGreaterThanOrEqual(5000);
  });

  it("the sweep settles recent pending orders and skips old ones", async () => {
    pending("s1");
    pending("s2");
    sqlite
      .prepare(`UPDATE shop_orders SET created_at = ? WHERE id = 's2'`)
      .run(
        new Date(Date.parse(NOW) - SWEEP_LOOKBACK_MS - 60_000).toISOString(),
      );
    const spy = vi.fn(async (url: string) => {
      const id = String(url).split("/").pop()!.replace("ch_", "");
      const body = succeeded(id);
      return {
        ok: true,
        status: 200,
        json: async () => body,
        text: async () => "",
      };
    });
    vi.stubGlobal("fetch", spy);
    const url = new URL("http://localhost/api/shop/cron/sweep");
    const result = await reconcilePendingBeamOrders(
      {
        env: paymentsEnv() as unknown as App.Platform["env"],
        content: contentStub,
        url,
        request: new Request(url),
      },
      new Date(NOW),
    );
    expect(result).toEqual({ checked: 1, settled: 1 });
    expect(orderRow("s1").status).toBe("paid");
    expect(orderRow("s2").status).toBe("pending");
  });
});

// ─── Stripe settlement checks (parity with Beam) ────────────

describe("Stripe checkout.session.completed is checked like Beam's", () => {
  const purchaseEvents = () =>
    (
      sqlite
        .prepare(`SELECT count(*) AS n FROM events WHERE name = 'purchase'`)
        .get() as { n: number }
    ).n;
  const session = (over: Record<string, unknown> = {}) =>
    JSON.stringify({
      id: `evt_${Math.random().toString(36).slice(2)}`,
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_chk_1",
          payment_intent: "pi_chk_1",
          client_reference_id: "KP-2026-chk1",
          amount_total: 25000,
          payment_status: "paid",
          ...over,
        },
      },
    });
  const pending = () =>
    seedOrder("chk1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "stripe",
      providerChargeId: "cs_chk_1",
    });

  it("refuses to settle a session whose amount differs from the order total", async () => {
    pending();
    const res = await postStripeWebhook(session({ amount_total: 100 }));
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ settled: false });
    expect(orderRow("chk1").financial_status).toBe("pending");
  });

  it("refuses a session that names a different order", async () => {
    pending();
    await postStripeWebhook(
      session({ client_reference_id: "KP-2026-someone-else" }),
    );
    expect(orderRow("chk1").financial_status).toBe("pending");
  });

  it("a redelivered completion records one purchase event, not two", async () => {
    pending();
    const before = purchaseEvents();
    await postStripeWebhook(session());
    await postStripeWebhook(session());
    expect(orderRow("chk1").financial_status).toBe("paid");
    expect(purchaseEvents() - before).toBe(1);
  });

  it("records the discount use for a card payment (markPaid finalises it)", async () => {
    pending();
    sqlite
      .prepare(
        `INSERT INTO shop_discount_codes
           (id, code, kind, value_satang, max_redemptions, active, created_at, updated_at)
         VALUES ('d-once', 'ONCE', 'fixed_satang', 1000, 1, 1, ?, ?)`,
      )
      .run(NOW, NOW);
    sqlite
      .prepare(
        `UPDATE shop_orders SET discount_id = 'd-once', discount_satang = 1000 WHERE id = 'chk1'`,
      )
      .run();
    await postStripeWebhook(session());
    expect(
      sqlite
        .prepare(
          `SELECT order_id, status FROM shop_discount_redemptions WHERE discount_id = 'd-once'`,
        )
        .all(),
    ).toEqual([{ order_id: "chk1", status: "redeemed" }]);
  });
});

// ─── Admin refund idempotency ───────────────────────────────

describe("admin refund action is idempotent BEFORE the provider is called", () => {
  it("a resubmitted form refunds once and forwards the key to the provider", async () => {
    const calls: Array<{ amount: number; idempotencyKey?: string }> = [];
    registerPaymentProvider({
      name: "countpay",
      capabilities: { partialRefunds: true },
      createCharge: async () => ({ ok: true, providerChargeId: "x" }),
      refund: async (input) => {
        calls.push({
          amount: Number(input.amount),
          idempotencyKey: input.idempotencyKey,
        });
        return { ok: true, providerRefundId: `rf_${calls.length}` };
      },
      verifyWebhook: () => ({ ok: false, code: "NOPE", message: "unused" }),
    });
    seedOrder("ord-r", { providerName: "countpay", totalSatang: 100000 });

    const submit = () => {
      const fd = new FormData();
      fd.set("amount", "100");
      fd.set("kind", "refund_partial");
      fd.set("idempotencyKey", "form-nonce-7");
      const url = new URL("http://localhost/admin/shop/orders/ord-r");
      return adminOrderActions.refund({
        request: new Request(url, { method: "POST", body: fd }),
        url,
        params: { id: "ord-r" },
        platform: { env: paymentsEnv() },
        locals: {
          user: { id: "admin-1", email: "admin@example.com", role: "admin" },
          content: contentStub,
        },
      } as unknown as Parameters<typeof adminOrderActions.refund>[0]);
    };

    expect(await submit()).toMatchObject({ success: true });
    expect(await submit()).toMatchObject({ success: true });
    expect(calls).toEqual([{ amount: 10000, idempotencyKey: "form-nonce-7" }]);
    expect(adjustmentRows("ord-r")).toHaveLength(1);
  });
});

// ─── /pay never touches a settled order ─────────────────────

describe("checkout/pay racing a payment webhook", () => {
  async function postPay(orderId: string) {
    const url = new URL("http://localhost/api/shop/checkout/pay");
    return payPOST({
      request: new Request(url, {
        method: "POST",
        body: JSON.stringify({ orderId }),
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
      }),
      url,
      cookies: { get: () => undefined },
      platform: { env: paymentsEnv() },
      locals: { content: contentStub, user: null },
    } as unknown as Parameters<typeof payPOST>[0]);
  }

  it("does not overwrite the charge id or show a new link when the order was paid mid-request", async () => {
    seedOrder("ord-1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "racepay",
      providerChargeId: "link_old",
    });
    registerPaymentProvider({
      name: "racepay",
      createCharge: async () => {
        // The payment webhook settles the order while this request is
        // still creating a fresh charge at the provider.
        await new OrderService(d1).markPaid({
          orderId: "ord-1",
          providerChargeId: "ch_settled",
        });
        return {
          ok: true,
          providerChargeId: "link_new",
          paymentUrl: "https://pay.example/new",
        };
      },
      refund: async () => ({ ok: true, providerRefundId: "rf" }),
      verifyWebhook: () => ({ ok: false, code: "NOPE", message: "unused" }),
    });
    const res = await postPay("ord-1");
    expect(res.status).toBe(409);
    const body = (await res.json()) as { code?: string; paymentUrl?: string };
    expect(body.code).toBe("ORDER_NOT_PENDING");
    expect(body.paymentUrl).toBeUndefined();
    const row = orderRow("ord-1");
    expect(row.financial_status).toBe("paid");
    expect(row.provider_charge_id).toBe("ch_settled");
  });

  it("still stores the new charge and provider on a pending order", async () => {
    seedOrder("ord-1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "beam",
      providerChargeId: null,
    });
    registerPaymentProvider({
      name: "racepay",
      createCharge: async () => ({
        ok: true,
        providerChargeId: "link_new",
        paymentUrl: "https://pay.example/new",
      }),
      refund: async () => ({ ok: true, providerRefundId: "rf" }),
      verifyWebhook: () => ({ ok: false, code: "NOPE", message: "unused" }),
    });
    sqlite
      .prepare(
        `UPDATE shop_orders SET provider_name = 'racepay' WHERE id = 'ord-1'`,
      )
      .run();
    const res = await postPay("ord-1");
    expect(res.status).toBe(200);
    const row = orderRow("ord-1");
    expect(row.provider_charge_id).toBe("link_new");
    expect(row.provider_name).toBe("racepay");
  });

  it("attachProviderCharge leaves a paid order untouched", async () => {
    seedOrder("ord-1", {
      providerChargeId: "pi_settled",
      providerName: "stripe",
    });
    const changed = await new OrderService(d1).attachProviderCharge({
      orderId: "ord-1",
      providerChargeId: "cs_new",
      providerName: "beam",
    });
    expect(changed).toBe(false);
    const row = orderRow("ord-1");
    expect(row.provider_charge_id).toBe("pi_settled");
    expect(row.provider_name).toBe("stripe");
  });
});

// ─── Refunds need a payment ─────────────────────────────────

describe("refunds are refused on orders that were never paid", () => {
  it("recordRefund on a pending order throws and leaves the order payable", async () => {
    seedOrder("ord-1", { status: "pending", financialStatus: "pending" });
    const svc = new OrderService(d1);
    await expect(
      svc.recordRefund({
        orderId: "ord-1",
        amountSatang: 1000,
        kind: "refund_partial",
        idempotencyKey: "k1",
      }),
    ).rejects.toThrow(/has not been paid/);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
    expect(orderRow("ord-1").financial_status).toBe("pending");
  });

  it("a refund webhook for a pending order books nothing, and a later payment still settles it", async () => {
    seedOrder("ord-1", { status: "pending", financialStatus: "pending" });
    const refund = await postBeamWebhook(
      JSON.stringify({
        refundId: "rf_1",
        chargeId: "ch_real_1",
        referenceId: "KP-2026-ord-1",
        amount: 25000,
        status: "SUCCEEDED",
      }),
      "refund.succeeded",
    );
    expect(refund.status).toBe(200);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
    expect(orderRow("ord-1").financial_status).toBe("pending");

    const paid = await postBeamWebhook(
      JSON.stringify({
        chargeId: "ch_real_1",
        referenceId: "KP-2026-ord-1",
        amount: 25000,
        status: "SUCCEEDED",
      }),
      "charge.succeeded",
    );
    expect(paid.status).toBe(200);
    expect(orderRow("ord-1").financial_status).toBe("paid");
  });

  it("a cancelled order that was never paid cannot be refunded", async () => {
    seedOrder("ord-1", { status: "cancelled", financialStatus: "cancelled" });
    const svc = new OrderService(d1);
    await expect(
      svc.recordRefund({
        orderId: "ord-1",
        amountSatang: 1000,
        kind: "refund_partial",
      }),
    ).rejects.toThrow(/has not been paid/);
  });

  it("a paid order that was later cancelled can still be refunded", async () => {
    seedOrder("ord-1", { status: "cancelled", financialStatus: "cancelled" });
    sqlite
      .prepare(`UPDATE shop_orders SET paid_at = ? WHERE id = 'ord-1'`)
      .run(NOW);
    const svc = new OrderService(d1);
    const r = await svc.recordRefund({
      orderId: "ord-1",
      amountSatang: 25000,
      kind: "refund_full",
    });
    expect(r.financialStatus).toBe("refunded");
  });

  it("the admin refund action refuses a pending order before calling the provider", async () => {
    let providerCalled = false;
    registerPaymentProvider({
      name: "fakepay",
      capabilities: { partialRefunds: true },
      createCharge: async () => ({ ok: true, providerChargeId: "x" }),
      refund: async () => {
        providerCalled = true;
        return { ok: true, providerRefundId: "rf_fake" };
      },
      verifyWebhook: () => ({ ok: false, code: "NOPE", message: "unused" }),
    });
    seedOrder("ord-1", {
      status: "pending",
      financialStatus: "pending",
      providerName: "fakepay",
    });
    const fd = new FormData();
    fd.set("amount", "100");
    fd.set("kind", "refund_partial");
    fd.set("idempotencyKey", "nonce-unpaid");
    const url = new URL("http://localhost/admin/shop/orders/ord-1");
    const result = (await adminOrderActions.refund({
      request: new Request(url, { method: "POST", body: fd }),
      url,
      params: { id: "ord-1" },
      platform: { env: paymentsEnv() },
      locals: {
        user: { id: "admin-1", email: "admin@example.com", role: "admin" },
        content: contentStub,
      },
    } as unknown as Parameters<typeof adminOrderActions.refund>[0])) as {
      status?: number;
      data?: { error?: string };
    };
    expect(result.status).toBe(400);
    expect(result.data?.error).toMatch(/not been paid/);
    expect(providerCalled).toBe(false);
    expect(adjustmentRows("ord-1")).toHaveLength(0);
  });
});

// ─── Payment ledger through the real routes (0058) ──────────
describe("payment ledger via webhooks, reconcile and /pay (0058)", () => {
  const ledger = (orderId: string) =>
    sqlite
      .prepare(
        `SELECT provider, method, provider_ref, provider_charge_id, status, amount_satang
           FROM shop_payment_transactions WHERE order_id = ? ORDER BY created_at, rowid`,
      )
      .all(orderId) as Array<{
      provider: string;
      method: string | null;
      provider_ref: string | null;
      provider_charge_id: string | null;
      status: string;
      amount_satang: number;
    }>;
  const pendingWithLink = async (id: string, ref: string) => {
    seedOrder(id, {
      orderNumber: `KP-2026-${id}`,
      status: "pending",
      financialStatus: "pending",
      providerChargeId: null,
    });
    await new OrderService(d1).attachProviderCharge({
      orderId: id,
      providerChargeId: ref,
      providerName: "beam",
    });
  };

  it("duplicate charge.succeeded webhooks: one succeeded row, method from the payload", async () => {
    await pendingWithLink("lg1", "plink_lg1");
    const body = JSON.stringify({
      chargeId: "ch_lg1",
      referenceId: "KP-2026-lg1",
      status: "SUCCEEDED",
      amount: 25000,
      currency: "THB",
      paymentMethod: { paymentMethodType: "QR_PROMPT_PAY" },
    });
    expect((await postBeamWebhook(body, "charge.succeeded")).status).toBe(200);
    expect((await postBeamWebhook(body, "charge.succeeded")).status).toBe(200);
    expect(ledger("lg1")).toEqual([
      {
        provider: "beam",
        method: "promptpay",
        provider_ref: "plink_lg1",
        provider_charge_id: "ch_lg1",
        status: "succeeded",
        amount_satang: 25000,
      },
    ]);
    expect(
      (
        sqlite
          .prepare(`SELECT payment_method FROM shop_orders WHERE id = 'lg1'`)
          .get() as { payment_method: string | null }
      ).payment_method,
    ).toBe("promptpay");
  });

  it("charge.failed marks the attempt failed and leaves the order payable; a late success still settles", async () => {
    seedOrder("lg2", {
      orderNumber: "KP-2026-lg2",
      status: "pending",
      financialStatus: "pending",
      providerChargeId: null,
    });
    await new OrderService(d1).attachProviderCharge({
      orderId: "lg2",
      providerChargeId: "ch_lg2",
      providerName: "beam",
      method: "promptpay",
    });
    const failed = JSON.stringify({
      chargeId: "ch_lg2",
      referenceId: "KP-2026-lg2",
      status: "FAILED",
    });
    expect((await postBeamWebhook(failed, "charge.failed")).status).toBe(200);
    expect(ledger("lg2").map((r) => r.status)).toEqual(["failed"]);
    expect(orderRow("lg2").financial_status).toBe("pending");
    // Out of order: the success for the same charge arrives later.
    const ok = JSON.stringify({
      chargeId: "ch_lg2",
      referenceId: "KP-2026-lg2",
      status: "SUCCEEDED",
      amount: 25000,
      currency: "THB",
    });
    expect((await postBeamWebhook(ok, "charge.succeeded")).status).toBe(200);
    expect(ledger("lg2").map((r) => r.status)).toEqual(["succeeded"]);
    // And a failed redelivery after the success changes nothing.
    expect((await postBeamWebhook(failed, "charge.failed")).status).toBe(200);
    expect(ledger("lg2").map((r) => r.status)).toEqual(["succeeded"]);
    expect(orderRow("lg2").financial_status).toBe("paid");
  });

  it("payment_link.expired marks the link attempt failed", async () => {
    await pendingWithLink("lg3", "plink_lg3");
    const body = JSON.stringify({
      paymentLinkId: "plink_lg3",
      status: "EXPIRED",
      order: { referenceId: "KP-2026-lg3" },
    });
    expect((await postBeamWebhook(body, "payment_link.expired")).status).toBe(
      200,
    );
    expect(ledger("lg3").map((r) => r.status)).toEqual(["failed"]);
    expect(orderRow("lg3").status).toBe("pending");
  });

  it("an amount mismatch is not applied: no ledger success, order pending (0059: recorded as unapplied)", async () => {
    await pendingWithLink("lg4", "plink_lg4");
    const body = JSON.stringify({
      chargeId: "ch_lg4",
      referenceId: "KP-2026-lg4",
      status: "SUCCEEDED",
      amount: 100,
      currency: "THB",
    });
    expect((await postBeamWebhook(body, "charge.succeeded")).status).toBe(200);
    expect(ledger("lg4").map((r) => [r.status, r.amount_satang])).toEqual([
      ["pending", 25000],
      ["unapplied", 100],
    ]);
    expect(orderRow("lg4").financial_status).toBe("pending");
  });

  it("Stripe completion records a stripe/card success on the session's attempt", async () => {
    seedOrder("lg5", {
      orderNumber: "KP-2026-lg5",
      status: "pending",
      financialStatus: "pending",
      providerName: "stripe",
      providerChargeId: null,
    });
    await new OrderService(d1).attachProviderCharge({
      orderId: "lg5",
      providerChargeId: "cs_lg5",
      providerName: "stripe",
      method: "card",
    });
    const body = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_lg5",
          payment_intent: "pi_lg5",
          client_reference_id: "KP-2026-lg5",
          amount_total: 25000,
          payment_status: "paid",
        },
      },
    });
    expect((await postStripeWebhook(body)).status).toBe(200);
    expect((await postStripeWebhook(body)).status).toBe(200);
    expect(ledger("lg5")).toEqual([
      expect.objectContaining({
        provider: "stripe",
        method: "card",
        provider_ref: "cs_lg5",
        provider_charge_id: "pi_lg5",
        status: "succeeded",
      }),
    ]);
  });

  it("the reconcile sweep marks a dead attempt failed without touching the order", async () => {
    seedOrder("lg7", {
      orderNumber: "KP-2026-lg7",
      status: "pending",
      financialStatus: "pending",
      providerChargeId: null,
    });
    sqlite
      .prepare(`UPDATE shop_orders SET created_at = ? WHERE id = 'lg7'`)
      .run(new Date().toISOString());
    await new OrderService(d1).attachProviderCharge({
      orderId: "lg7",
      providerChargeId: "ch_lg7",
      providerName: "beam",
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        status: 200,
        json: async () => ({ chargeId: "ch_lg7", status: "EXPIRED" }),
        text: async () => "",
      })),
    );
    const url = new URL("http://localhost/cron");
    await reconcilePendingBeamOrders({
      env: paymentsEnv() as unknown as App.Platform["env"],
      content: contentStub,
      url,
      request: new Request(url),
    });
    expect(ledger("lg7").map((r) => r.status)).toEqual(["failed"]);
    expect(orderRow("lg7").financial_status).toBe("pending");
  });

  it("/pay opens an attempt row for the charge it stored", async () => {
    seedOrder("lg6", {
      status: "pending",
      financialStatus: "pending",
      providerName: "ledgerpay",
      providerChargeId: null,
    });
    registerPaymentProvider({
      name: "ledgerpay",
      createCharge: async () => ({
        ok: true,
        providerChargeId: "link_lg6",
        paymentUrl: "https://pay.example/lg6",
      }),
      refund: async () => ({ ok: true, providerRefundId: "rf" }),
      verifyWebhook: () => ({ ok: false, code: "NOPE", message: "unused" }),
    });
    const url = new URL("http://localhost/api/shop/checkout/pay");
    const res = await payPOST({
      request: new Request(url, {
        method: "POST",
        body: JSON.stringify({ orderId: "lg6" }),
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
      }),
      url,
      cookies: { get: () => undefined },
      platform: { env: paymentsEnv() },
      locals: { content: contentStub, user: null },
    } as unknown as Parameters<typeof payPOST>[0]);
    expect(res.status).toBe(200);
    expect(ledger("lg6")).toEqual([
      expect.objectContaining({
        provider: "ledgerpay",
        provider_ref: "link_lg6",
        status: "pending",
        amount_satang: 25000,
      }),
    ]);
  });
});

// ─── Unapplied money + gateway event log (0059) ─────────────
describe("unapplied money and the gateway event log (0059)", () => {
  const tx = (orderId: string) =>
    sqlite
      .prepare(
        `SELECT id, provider, provider_charge_id, status, amount_satang, resolved_at, note
           FROM shop_payment_transactions WHERE order_id = ? ORDER BY created_at, rowid`,
      )
      .all(orderId) as Array<{
      id: string;
      provider: string;
      provider_charge_id: string | null;
      status: string;
      amount_satang: number;
      resolved_at: string | null;
      note: string | null;
    }>;
  const events = (orderId: string) =>
    sqlite
      .prepare(
        `SELECT source, outcome, detail, payload FROM shop_payment_events
          WHERE order_id = ? ORDER BY created_at, rowid`,
      )
      .all(orderId) as Array<{
      source: string;
      outcome: string;
      detail: string | null;
      payload: string | null;
    }>;
  const succeeded = (id: string, chargeId: string, amount = 25000) =>
    JSON.stringify({
      chargeId,
      referenceId: `KP-2026-${id}`,
      status: "SUCCEEDED",
      amount,
      currency: "THB",
      customer: { name: "Somchai", email: "buyer@example.com" },
    });
  const pendingOrder = (id: string, charge: string | null = null) =>
    seedOrder(id, {
      orderNumber: `KP-2026-${id}`,
      status: "pending",
      financialStatus: "pending",
      providerChargeId: charge,
    });
  /** Beam API stub for the "same payment as the settled one?" lookup. */
  const stubBeamApi = (
    routes: Record<string, { status: number; body?: unknown }>,
  ) => {
    const spy = vi.fn(async (url: string) => {
      const path = String(url).replace(/^https:\/\/[^/]+/, "");
      const key = Object.keys(routes)
        .sort((a, b) => b.length - a.length)
        .find((k) => path.startsWith(k));
      const r = key ? routes[key] : { status: 404 };
      return {
        ok: r.status >= 200 && r.status < 300,
        status: r.status,
        json: async () => r.body,
        text: async () => JSON.stringify(r.body ?? ""),
      };
    });
    vi.stubGlobal("fetch", spy);
    return spy;
  };

  it("paid after cancel: recorded as unapplied, order stays cancelled, replay records nothing", async () => {
    seedOrder("u1", {
      orderNumber: "KP-2026-u1",
      status: "cancelled",
      financialStatus: "cancelled",
      providerChargeId: "ch_u1",
    });
    const res = await postBeamWebhook(
      succeeded("u1", "ch_u1"),
      "charge.succeeded",
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ settled: false, unapplied: true });
    expect(orderRow("u1")).toMatchObject({
      status: "cancelled",
      financial_status: "cancelled",
    });
    expect(tx("u1")).toEqual([
      expect.objectContaining({
        provider_charge_id: "ch_u1",
        status: "unapplied",
        amount_satang: 25000,
        resolved_at: null,
      }),
    ]);
    // Duplicate delivery: still one row, logged as a duplicate.
    expect(
      (await postBeamWebhook(succeeded("u1", "ch_u1"), "charge.succeeded"))
        .status,
    ).toBe(200);
    expect(tx("u1")).toHaveLength(1);
    expect(events("u1").map((e) => e.outcome)).toEqual([
      "recorded",
      "duplicate",
    ]);
    // The logged payload is PII-free.
    const payload = events("u1")[0].payload ?? "";
    expect(payload).toContain("ch_u1");
    expect(payload).not.toContain("Somchai");
    expect(payload).not.toContain("buyer@example.com");
  });

  it("wrong amount: unapplied, order stays payable; the correct payment then settles it", async () => {
    pendingOrder("u2", "ch_u2_short");
    expect(
      (
        await postBeamWebhook(
          succeeded("u2", "ch_u2_short", 20000),
          "charge.succeeded",
        )
      ).status,
    ).toBe(200);
    expect(orderRow("u2").financial_status).toBe("pending");
    expect(tx("u2")).toEqual([
      expect.objectContaining({
        provider_charge_id: "ch_u2_short",
        status: "unapplied",
        amount_satang: 20000,
      }),
    ]);
    expect(
      (await postBeamWebhook(succeeded("u2", "ch_u2_ok"), "charge.succeeded"))
        .status,
    ).toBe(200);
    expect(orderRow("u2").financial_status).toBe("paid");
    expect(tx("u2").map((r) => [r.status, r.amount_satang])).toEqual([
      ["unapplied", 20000],
      ["succeeded", 25000],
    ]);
  });

  it("second payment on a paid order (distinct charges): unapplied; order untouched", async () => {
    pendingOrder("u3", null);
    await new OrderService(d1).attachProviderCharge({
      orderId: "u3",
      providerChargeId: "ch_u3_qr",
      providerName: "beam",
      method: "promptpay",
    });
    expect(
      (await postBeamWebhook(succeeded("u3", "ch_u3_qr"), "charge.succeeded"))
        .status,
    ).toBe(200);
    // Beam says the stored id is a real charge → the new one is distinct.
    stubBeamApi({
      "/api/v1/charges/ch_u3_qr": {
        status: 200,
        body: { status: "SUCCEEDED", amount: 25000 },
      },
    });
    const res = await postBeamWebhook(
      succeeded("u3", "ch_u3_link"),
      "charge.succeeded",
    );
    expect(res.status).toBe(200);
    expect(orderRow("u3")).toMatchObject({
      financial_status: "paid",
      provider_charge_id: "ch_u3_qr",
      provider_name: "beam",
    });
    expect(tx("u3").map((r) => [r.provider_charge_id, r.status])).toEqual([
      ["ch_u3_qr", "succeeded"],
      ["ch_u3_link", "unapplied"],
    ]);
  });

  it("payment_link.paid then charge.succeeded for the SAME payment is a duplicate (charge id adopted)", async () => {
    pendingOrder("u4", null);
    await new OrderService(d1).attachProviderCharge({
      orderId: "u4",
      providerChargeId: "plink_u4",
      providerName: "beam",
    });
    const linkPaid = JSON.stringify({
      paymentLinkId: "plink_u4",
      status: "PAID",
      order: { netAmount: 25000, currency: "THB", referenceId: "KP-2026-u4" },
    });
    expect((await postBeamWebhook(linkPaid, "payment_link.paid")).status).toBe(
      200,
    );
    expect(orderRow("u4").provider_charge_id).toBe("plink_u4");
    stubBeamApi({
      "/api/v1/payment-links/plink_u4": {
        status: 200,
        body: { status: "PAID", order: { netAmount: 25000 } },
      },
      "/api/v1/charges?sourceId=plink_u4": {
        status: 200,
        body: {
          data: [{ chargeId: "ch_u4", status: "SUCCEEDED", amount: 25000 }],
        },
      },
    });
    expect(
      (await postBeamWebhook(succeeded("u4", "ch_u4"), "charge.succeeded"))
        .status,
    ).toBe(200);
    expect(tx("u4").map((r) => [r.provider_charge_id, r.status])).toEqual([
      ["ch_u4", "succeeded"],
    ]);
    // Refunds now have the real charge id.
    expect(orderRow("u4").provider_charge_id).toBe("ch_u4");
    // And a redelivery is a plain duplicate (no Beam call needed).
    const spy = stubBeamApi({});
    expect(
      (await postBeamWebhook(succeeded("u4", "ch_u4"), "charge.succeeded"))
        .status,
    ).toBe(200);
    expect(spy).not.toHaveBeenCalled();
    expect(tx("u4")).toHaveLength(1);
  });

  it("a capture on a paid order that cannot be classified (Beam down) is retried, never guessed", async () => {
    pendingOrder("u5", null);
    await new OrderService(d1).attachProviderCharge({
      orderId: "u5",
      providerChargeId: "plink_u5",
      providerName: "beam",
    });
    await postBeamWebhook(
      JSON.stringify({
        paymentLinkId: "plink_u5",
        status: "PAID",
        order: { netAmount: 25000, referenceId: "KP-2026-u5" },
      }),
      "payment_link.paid",
    );
    stubBeamApi({ "/api/v1/": { status: 503 } });
    const res = await postBeamWebhook(
      succeeded("u5", "ch_u5"),
      "charge.succeeded",
    );
    expect(res.status).toBe(503);
    expect(tx("u5").map((r) => r.status)).toEqual(["succeeded"]);
    expect(events("u5").at(-1)).toMatchObject({ outcome: "error" });
  });

  it("currency mismatch is refused and NOT booked (unit unknown)", async () => {
    pendingOrder("u6", "ch_u6");
    const body = JSON.stringify({
      chargeId: "ch_u6",
      referenceId: "KP-2026-u6",
      status: "SUCCEEDED",
      amount: 25000,
      currency: "USD",
    });
    expect((await postBeamWebhook(body, "charge.succeeded")).status).toBe(200);
    expect(tx("u6")).toHaveLength(0);
    expect(orderRow("u6").financial_status).toBe("pending");
    expect(events("u6")).toEqual([
      expect.objectContaining({ outcome: "refused" }),
    ]);
  });

  it("a Beam refund of the unapplied charge resolves it and leaves the order's refund ledger alone", async () => {
    seedOrder("u7", {
      orderNumber: "KP-2026-u7",
      status: "cancelled",
      financialStatus: "cancelled",
      providerChargeId: "ch_u7",
    });
    await postBeamWebhook(succeeded("u7", "ch_u7"), "charge.succeeded");
    const refund = JSON.stringify({
      refundId: "rf_u7",
      chargeId: "ch_u7",
      referenceId: "KP-2026-u7",
      amount: 25000,
      status: "SUCCEEDED",
    });
    expect((await postBeamWebhook(refund, "refund.succeeded")).status).toBe(
      200,
    );
    expect(tx("u7")[0].resolved_at).not.toBeNull();
    expect(adjustmentRows("u7")).toHaveLength(0);
    expect(orderRow("u7").financial_status).toBe("cancelled");
  });

  it("Stripe: a second completed session on a paid order is unapplied", async () => {
    seedOrder("u8", {
      orderNumber: "KP-2026-u8",
      status: "paid",
      financialStatus: "paid",
      providerName: "stripe",
      providerChargeId: "pi_first",
    });
    const body = JSON.stringify({
      type: "checkout.session.completed",
      data: {
        object: {
          id: "cs_second",
          payment_intent: "pi_second",
          client_reference_id: "KP-2026-u8",
          amount_total: 25000,
          payment_status: "paid",
        },
      },
    });
    expect((await postStripeWebhook(body)).status).toBe(200);
    expect((await postStripeWebhook(body)).status).toBe(200);
    expect(tx("u8")).toEqual([
      expect.objectContaining({
        provider: "stripe",
        provider_charge_id: "pi_second",
        status: "unapplied",
      }),
    ]);
    expect(orderRow("u8").provider_charge_id).toBe("pi_first");
  });

  it("reconcile: Beam reports the wrong amount → unapplied, order stays pending", async () => {
    pendingOrder("u9", "ch_u9");
    sqlite
      .prepare(`UPDATE shop_orders SET created_at = ? WHERE id = 'u9'`)
      .run(new Date().toISOString());
    stubBeamApi({
      "/api/v1/charges/ch_u9": {
        status: 200,
        body: { status: "SUCCEEDED", amount: 100, referenceId: "KP-2026-u9" },
      },
    });
    const url = new URL("http://localhost/cron");
    await reconcilePendingBeamOrders({
      env: paymentsEnv() as unknown as App.Platform["env"],
      content: contentStub,
      url,
      request: new Request(url),
    });
    expect(orderRow("u9").financial_status).toBe("pending");
    expect(tx("u9")).toEqual([
      expect.objectContaining({ status: "unapplied", amount_satang: 100 }),
    ]);
    expect(events("u9")).toEqual([
      expect.objectContaining({ source: "cron", outcome: "recorded" }),
    ]);
  });

  describe("a link payment whose attempt a QR superseded", () => {
    afterEach(() => vi.unstubAllGlobals());
    const ledger = (orderId: string) =>
      sqlite
        .prepare(
          `SELECT provider_ref, provider_charge_id, status, amount_satang
             FROM shop_payment_transactions WHERE order_id = ?
            ORDER BY created_at, rowid`,
        )
        .all(orderId) as Array<{
        provider_ref: string | null;
        provider_charge_id: string | null;
        status: string;
        amount_satang: number;
      }>;
    const linkPaid = (id: string, linkId: string) =>
      JSON.stringify({
        paymentLinkId: linkId,
        status: "PAID",
        order: {
          netAmount: 25000,
          currency: "THB",
          referenceId: `KP-2026-${id}`,
        },
      });
    /** Link L opened, then QR Q (which supersedes L). */
    const linkThenQr = async (id: string) => {
      pendingOrder(id, null);
      const svc = new OrderService(d1);
      await svc.attachProviderCharge({
        orderId: id,
        providerChargeId: `plink_${id}`,
        providerName: "beam",
      });
      await svc.attachProviderCharge({
        orderId: id,
        providerChargeId: `ch_qr_${id}`,
        providerName: "beam",
        method: "promptpay",
      });
    };
    /** Beam: the customer paid on the hosted page L (charge ch_C). */
    const beamKnowsLinkCharge = (id: string) =>
      stubBeamApi({
        [`/api/v1/charges/ch_c_${id}`]: {
          status: 200,
          body: { status: "SUCCEEDED", amount: 25000 },
        },
        [`/api/v1/payment-links/plink_${id}`]: {
          status: 200,
          body: { status: "PAID", order: { netAmount: 25000 } },
        },
        [`/api/v1/charges?sourceId=plink_${id}`]: {
          status: 200,
          body: {
            data: [
              { chargeId: `ch_c_${id}`, status: "SUCCEEDED", amount: 25000 },
            ],
          },
        },
      });

    it("charge.succeeded then payment_link.paid: one payment, no refund due", async () => {
      await linkThenQr("lq1");
      beamKnowsLinkCharge("lq1");
      expect(
        (
          await postBeamWebhook(
            succeeded("lq1", "ch_c_lq1"),
            "charge.succeeded",
          )
        ).status,
      ).toBe(200);
      const res = await postBeamWebhook(
        linkPaid("lq1", "plink_lq1"),
        "payment_link.paid",
      );
      expect(res.status).toBe(200);
      expect(await res.json()).not.toMatchObject({ unapplied: true });
      expect(ledger("lq1").filter((r) => r.status === "unapplied")).toEqual([]);
      expect(ledger("lq1").filter((r) => r.status === "succeeded")).toEqual([
        expect.objectContaining({ provider_charge_id: "ch_c_lq1" }),
      ]);
      expect(orderRow("lq1").provider_charge_id).toBe("ch_c_lq1");
      expect(events("lq1").at(-1)).toMatchObject({ outcome: "duplicate" });
    });

    it("payment_link.paid then charge.succeeded: the link attempt is the payment, never the unpaid QR", async () => {
      await linkThenQr("lq2");
      expect(
        (
          await postBeamWebhook(
            linkPaid("lq2", "plink_lq2"),
            "payment_link.paid",
          )
        ).status,
      ).toBe(200);
      // The order must not point at the QR nobody paid: refunds go there.
      expect(orderRow("lq2")).toMatchObject({
        financial_status: "paid",
        provider_charge_id: "plink_lq2",
      });
      expect(ledger("lq2").map((r) => [r.provider_ref, r.status])).toEqual([
        ["plink_lq2", "succeeded"],
        ["ch_qr_lq2", "cancelled"],
      ]);
      beamKnowsLinkCharge("lq2");
      expect(
        (
          await postBeamWebhook(
            succeeded("lq2", "ch_c_lq2"),
            "charge.succeeded",
          )
        ).status,
      ).toBe(200);
      expect(ledger("lq2").filter((r) => r.status === "unapplied")).toEqual([]);
      // The real charge id is adopted for refunds.
      expect(orderRow("lq2").provider_charge_id).toBe("ch_c_lq2");
      expect(ledger("lq2")[0]).toMatchObject({
        provider_ref: "plink_lq2",
        provider_charge_id: "ch_c_lq2",
        status: "succeeded",
      });
    });

    it("a DIFFERENT charge behind the link is a second payment, recorded once under its charge id", async () => {
      await linkThenQr("lq3");
      stubBeamApi({
        "/api/v1/charges/ch_qr_lq3": {
          status: 200,
          body: { status: "SUCCEEDED", amount: 25000 },
        },
        "/api/v1/payment-links/plink_lq3": {
          status: 200,
          body: { status: "PAID", order: { netAmount: 25000 } },
        },
        "/api/v1/charges?sourceId=plink_lq3": {
          status: 200,
          body: {
            data: [
              { chargeId: "ch_other_lq3", status: "SUCCEEDED", amount: 25000 },
            ],
          },
        },
      });
      // The QR paid the order.
      await postBeamWebhook(succeeded("lq3", "ch_qr_lq3"), "charge.succeeded");
      // Then the hosted page was paid too: link event, then its charge.
      const res = await postBeamWebhook(
        linkPaid("lq3", "plink_lq3"),
        "payment_link.paid",
      );
      expect(await res.json()).toMatchObject({ unapplied: true });
      await postBeamWebhook(
        succeeded("lq3", "ch_other_lq3"),
        "charge.succeeded",
      );
      expect(ledger("lq3").filter((r) => r.status === "unapplied")).toEqual([
        expect.objectContaining({
          provider_ref: "plink_lq3",
          provider_charge_id: "ch_other_lq3",
          amount_satang: 25000,
        }),
      ]);
    });

    it("a link event on a paid order whose charge cannot be looked up is retried, never booked", async () => {
      await linkThenQr("lq4");
      stubBeamApi({
        "/api/v1/charges/ch_c_lq4": {
          status: 200,
          body: { status: "SUCCEEDED", amount: 25000 },
        },
      });
      await postBeamWebhook(succeeded("lq4", "ch_c_lq4"), "charge.succeeded");
      stubBeamApi({ "/api/v1/": { status: 503 } });
      const res = await postBeamWebhook(
        linkPaid("lq4", "plink_lq4"),
        "payment_link.paid",
      );
      expect(res.status).toBe(503);
      expect(ledger("lq4").filter((r) => r.status === "unapplied")).toEqual([]);
    });
  });

  describe("a gateway capture on an order someone else settled", () => {
    afterEach(() => vi.unstubAllGlobals());
    const recordManual = async (id: string) => {
      const url = new URL("http://localhost/admin");
      const ctx = {
        env: paymentsEnv() as unknown as App.Platform["env"],
        content: contentStub,
        url,
        request: new Request(url),
      };
      const { drizzle } = await import("drizzle-orm/d1");
      const { shopOrders } = await import("./schema-cart");
      const { eq } = await import("drizzle-orm");
      const row = await drizzle(d1)
        .select()
        .from(shopOrders)
        .where(eq(shopOrders.id, id))
        .get();
      expect(row).toBeTruthy();
      const paid = await settleBeamPayment(ctx, row!, `manual:ptx_m_${id}`, {
        provider: "manual",
        method: "bank_transfer",
        manual: {
          txId: `ptx_m_${id}`,
          amountSatang: 25000,
          reference: "BANK-1",
          note: null,
          createdBy: "staff-1",
        },
      });
      expect(paid.justPaid).toBe(true);
    };

    it("Beam: a QR paid after staff recorded the payment is booked as refund due, not 503-looped", async () => {
      pendingOrder("sm1", null);
      await new OrderService(d1).attachProviderCharge({
        orderId: "sm1",
        providerChargeId: "ch_qr_sm1",
        providerName: "beam",
        method: "promptpay",
      });
      await recordManual("sm1");
      stubBeamApi({
        "/api/v1/charges/ch_qr_sm1": {
          status: 200,
          body: { status: "SUCCEEDED", amount: 25000 },
        },
      });
      const statuses: number[] = [];
      for (let i = 0; i < 3; i++) {
        statuses.push(
          (
            await postBeamWebhook(
              succeeded("sm1", "ch_qr_sm1"),
              "charge.succeeded",
            )
          ).status,
        );
      }
      expect(statuses).toEqual([200, 200, 200]);
      expect(
        tx("sm1").map((r) => [r.provider, r.provider_charge_id, r.status]),
      ).toEqual([
        ["beam", "ch_qr_sm1", "unapplied"],
        ["manual", "manual:ptx_m_sm1", "succeeded"],
      ]);
      expect(orderRow("sm1")).toMatchObject({
        financial_status: "paid",
        provider_charge_id: "manual:ptx_m_sm1",
      });
    });

    it("Stripe: a session completed after staff recorded the payment is booked as refund due", async () => {
      pendingOrder("sm2", "cs_sm2");
      await recordManual("sm2");
      const body = JSON.stringify({
        type: "checkout.session.completed",
        data: {
          object: {
            id: "cs_sm2",
            payment_intent: "pi_sm2",
            client_reference_id: "KP-2026-sm2",
            amount_total: 25000,
            payment_status: "paid",
          },
        },
      });
      expect((await postStripeWebhook(body)).status).toBe(200);
      expect((await postStripeWebhook(body)).status).toBe(200);
      expect(tx("sm2").filter((r) => r.status === "unapplied")).toEqual([
        expect.objectContaining({
          provider: "stripe",
          provider_charge_id: "pi_sm2",
        }),
      ]);
      expect(orderRow("sm2").provider_charge_id).toBe("manual:ptx_m_sm2");
    });
  });

  describe("admin resolve action", () => {
    async function resolve(
      role: string,
      fields: Record<string, string>,
      orderId = "r1",
    ) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.set(k, v);
      const url = new URL(`http://localhost/admin/shop/orders/${orderId}`);
      return adminOrderActions.resolveUnapplied({
        request: new Request(url, { method: "POST", body: fd }),
        url,
        params: { id: orderId },
        platform: { env: paymentsEnv() },
        locals: {
          user: { id: `${role}-1`, email: `${role}@example.com`, role },
          content: contentStub,
        },
      } as unknown as Parameters<typeof adminOrderActions.resolveUnapplied>[0]);
    }
    const seedUnapplied = async () => {
      seedOrder("r1", {
        orderNumber: "KP-2026-r1",
        status: "cancelled",
        financialStatus: "cancelled",
        providerChargeId: "ch_r1",
      });
      await postBeamWebhook(succeeded("r1", "ch_r1"), "charge.succeeded");
      return tx("r1")[0].id;
    };

    it("needs admin, a note, and resolves once (audit-logged)", async () => {
      const id = await seedUnapplied();
      sqlite
        .prepare(
          `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
           VALUES ('admin-1', 'Admin', 'admin@example.com', 1, 'admin', '2026-01-01', '2026-01-01')`,
        )
        .run();
      const asEditor = (await resolve("editor", { txId: id, note: "x" })) as {
        status?: number;
      };
      expect(asEditor.status).toBe(403);
      const noNote = (await resolve("admin", { txId: id, note: " " })) as {
        status?: number;
      };
      expect(noNote.status).toBe(400);
      expect(tx("r1")[0].resolved_at).toBeNull();

      expect(
        await resolve("admin", { txId: id, note: "Refunded in Beam RF1" }),
      ).toEqual({ paymentResolved: true });
      expect(tx("r1")[0].resolved_at).not.toBeNull();
      const audit = sqlite
        .prepare(`SELECT action, entity_id FROM audit_log WHERE action = ?`)
        .all("order.payment_unapplied_resolved");
      expect(audit).toEqual([
        { action: "order.payment_unapplied_resolved", entity_id: "r1" },
      ]);
      const again = (await resolve("admin", { txId: id, note: "again" })) as {
        status?: number;
      };
      expect(again.status).toBe(404);
    });

    it("cannot resolve a row through another order's URL", async () => {
      const id = await seedUnapplied();
      seedOrder("other", { orderNumber: "KP-2026-other" });
      const res = (await resolve(
        "admin",
        { txId: id, note: "wrong order" },
        "other",
      )) as { status?: number };
      expect(res.status).toBe(404);
      expect(tx("r1")[0].resolved_at).toBeNull();
    });
  });
});
