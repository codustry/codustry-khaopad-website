/**
 * Direct PromptPay + staff "Record payment" (PR 4), end to end against
 * real SQLite with every migration:
 *
 *  - checkout/pay shows the shop's own QR, keeps the order pending, opens
 *    one ledger attempt, and never calls a gateway;
 *  - nothing settles it automatically (reconcile, status checks);
 *  - only an admin can record a payment, only for the exact total on a
 *    pending order, once per form nonce, through the same markPaid batch;
 *  - refunds of offline payments record without moving money.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { POST as payPOST } from "../../routes/api/shop/checkout/pay/+server";
import { actions as orderActions } from "../../routes/(admin)/admin/shop/orders/[id]/+page.server";
import { actions as settingsActions } from "../../routes/(admin)/admin/shop/payments/+page.server";
import {
  reconcileBeamOrder,
  reconcilePendingBeamOrders,
} from "./beam-reconcile.server";
import { PROMPTPAY_DIRECT_SETTINGS_KEY } from "./promptpay-direct";
import { parseThaiQr } from "./promptpay";

let sqlite: Database.Database;
let d1: D1Database;
let fetchSpy: ReturnType<typeof vi.fn>;
const NOW = new Date().toISOString();

const contentStub = {
  listWebhooksByEvent: async () => [],
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
} as unknown as import("$lib/server/content/types").ContentProvider;

const env = () =>
  ({
    DB: d1,
    BEAM_MERCHANT_ID: "merchant-1",
    BEAM_API_KEY: "sk_beam_test",
    BEAM_WEBHOOK_SECRET: "whsec_test",
  }) as unknown as App.Platform["env"];

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  // Any gateway call in this suite is a bug: fail loudly.
  fetchSpy = vi.fn(async () => {
    throw new Error("unexpected network call");
  });
  vi.stubGlobal("fetch", fetchSpy);
  for (const [id, role] of [
    ["admin-1", "admin"],
    ["editor-1", "editor"],
  ]) {
    sqlite
      .prepare(
        `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
         VALUES (?, ?, ?, 1, ?, '2026-01-01', '2026-01-01')`,
      )
      .run(id, id, `${id}@example.com`, role);
  }
});
afterEach(() => vi.unstubAllGlobals());

function configure(value: Record<string, unknown>) {
  sqlite
    .prepare(`INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)`)
    .run(PROMPTPAY_DIRECT_SETTINGS_KEY, JSON.stringify(value));
}
const READY = {
  enabled: true,
  promptpayId: "081-234-5678",
  accountName: "Example Shop Co., Ltd.",
  holdHours: 24,
};

function seedOrder(
  id: string,
  opts: {
    status?: string;
    provider?: string | null;
    charge?: string | null;
    total?: number;
  } = {},
) {
  const status = opts.status ?? "pending";
  sqlite
    .prepare(
      `INSERT INTO shop_orders
         (id, order_number, email, status, financial_status, provider_name,
          provider_charge_id, subtotal_satang, total_satang, paid_at,
          created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      id,
      `KP-2026-${id}`,
      status,
      status,
      opts.provider === undefined ? "beam" : opts.provider,
      opts.charge ?? null,
      opts.total ?? 25000,
      opts.total ?? 25000,
      status === "paid" ? NOW : null,
      NOW,
      NOW,
    );
}

const order = (id: string) =>
  sqlite
    .prepare(
      `SELECT status, financial_status, provider_name, provider_charge_id,
              payment_method, paid_at FROM shop_orders WHERE id = ?`,
    )
    .get(id) as Record<string, string | null>;
const ledger = (id: string) =>
  sqlite
    .prepare(
      `SELECT id, kind, provider, method, provider_ref, provider_charge_id,
              reference, status, amount_satang, created_by, note
         FROM shop_payment_transactions WHERE order_id = ? ORDER BY created_at, rowid`,
    )
    .all(id) as Array<Record<string, string | number | null>>;

async function pay(orderId: string, method = "promptpay_direct") {
  const url = new URL("http://localhost/api/shop/checkout/pay");
  return payPOST({
    request: new Request(url, {
      method: "POST",
      body: JSON.stringify({ orderId, method }),
      headers: {
        "content-type": "application/json",
        origin: "http://localhost",
      },
    }),
    url,
    cookies: { get: () => undefined },
    platform: { env: env() },
    locals: { content: contentStub, user: null },
  } as unknown as Parameters<typeof payPOST>[0]);
}

async function runAction<K extends keyof typeof orderActions>(
  name: K,
  orderId: string,
  role: string,
  fields: Record<string, string>,
) {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  const url = new URL(`http://localhost/admin/shop/orders/${orderId}`);
  return orderActions[name]({
    request: new Request(url, { method: "POST", body: fd }),
    url,
    params: { id: orderId },
    platform: { env: env() },
    locals: {
      user: { id: `${role}-1`, email: `${role}@example.com`, role },
      content: contentStub,
    },
  } as unknown as Parameters<(typeof orderActions)[K]>[0]);
}

const record = (
  orderId: string,
  fields: Partial<Record<string, string>> = {},
  role = "admin",
) =>
  runAction("recordPayment", orderId, role, {
    method: "bank_transfer",
    amount: "250.00",
    reference: "KBANK-20261225-001",
    note: "Seen in the bank app",
    nonce: "nonce-aaaa-1111",
    ...fields,
  } as Record<string, string>);

describe("checkout/pay with direct PromptPay", () => {
  it("is refused while switched off, with no gateway fallback", async () => {
    seedOrder("d0");
    configure({ ...READY, enabled: false });
    const res = await pay("d0");
    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({
      code: "PROMPTPAY_DIRECT_UNAVAILABLE",
    });
    expect(ledger("d0")).toHaveLength(0);
    expect(order("d0").provider_name).toBe("beam");
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("is refused with an invalid PromptPay ID or no account name", async () => {
    seedOrder("d0b");
    configure({ ...READY, promptpayId: "12345" });
    expect((await pay("d0b")).status).toBe(503);
    configure({ ...READY, accountName: "" });
    expect((await pay("d0b")).status).toBe(503);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("returns the shop's QR for the exact amount and keeps the order pending", async () => {
    seedOrder("d1", { total: 18500 });
    configure(READY);
    const res = await pay("d1");
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      providerChargeId: string;
      qr: { image: string };
      direct: { accountName: string; amountSatang: number };
    };
    expect(body).toMatchObject({
      ok: true,
      providerChargeId: "ppd_KP-2026-d1",
      direct: { accountName: "Example Shop Co., Ltd.", amountSatang: 18500 },
    });
    expect(body.qr.image).toMatch(/^data:image\/svg\+xml;base64,/);
    expect(atob(body.qr.image.split(",")[1])).toContain("<svg");
    expect(order("d1")).toMatchObject({
      status: "pending",
      financial_status: "pending",
      provider_name: "promptpay_direct",
      provider_charge_id: "ppd_KP-2026-d1",
      paid_at: null,
    });
    expect(ledger("d1")).toEqual([
      expect.objectContaining({
        kind: "charge",
        provider: "promptpay_direct",
        method: "promptpay",
        provider_ref: "ppd_KP-2026-d1",
        status: "pending",
        amount_satang: 18500,
      }),
    ]);
    // Showing it again reuses the one attempt.
    expect((await pay("d1")).status).toBe(200);
    expect(ledger("d1").map((r) => r.status)).toEqual(["pending"]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("the payload pays the configured ID", async () => {
    const { promptpayDirectPayload } = await import("./promptpay-direct");
    const payload = promptpayDirectPayload(READY, 18500)!;
    const parsed = parseThaiQr(payload);
    expect(
      parsed.ok && parsed.qr.kind === "promptpay" && parsed.qr.promptpayId,
    ).toBe("0812345678");
    expect(payload).toContain("5406185.00");
    expect(promptpayDirectPayload(READY, 0)).toBeNull();
    expect(promptpayDirectPayload(READY, 1.5)).toBeNull();
  });
});

describe("a direct-transfer order is never settled automatically", () => {
  it("the reconcile sweep and the status check leave it alone", async () => {
    seedOrder("n1", { provider: "promptpay_direct", charge: "ppd_KP-2026-n1" });
    const ctx = {
      env: env(),
      content: contentStub,
      url: new URL("http://localhost/cron"),
      request: new Request("http://localhost/cron"),
    };
    const swept = await reconcilePendingBeamOrders(ctx);
    expect(swept.checked).toBe(0);
    const row = sqlite
      .prepare(`SELECT * FROM shop_orders WHERE id = 'n1'`)
      .get();
    const after = await reconcileBeamOrder(
      ctx,
      // Drizzle row shape is not needed: the guard reads providerName.
      {
        ...(row as object),
        providerName: "promptpay_direct",
        providerChargeId: "ppd_KP-2026-n1",
        status: "pending",
      } as never,
      "poll",
    );
    expect(after.status).toBe("pending");
    expect(order("n1").financial_status).toBe("pending");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("Record payment", () => {
  beforeEach(() => {
    configure(READY);
  });

  it("needs admin", async () => {
    seedOrder("r0");
    const res = (await record("r0", {}, "editor")) as { status?: number };
    expect(res.status).toBe(403);
    expect(order("r0").financial_status).toBe("pending");
    expect(ledger("r0")).toHaveLength(0);
  });

  it("refuses a bad nonce, an unknown method, a bad or different amount", async () => {
    seedOrder("r1");
    const statusOf = async (f: Record<string, string>) =>
      ((await record("r1", f)) as { status?: number }).status;
    expect(await statusOf({ nonce: "x" })).toBe(400);
    expect(await statusOf({ method: "crypto" })).toBe(400);
    expect(await statusOf({ amount: "abc" })).toBe(400);
    expect(await statusOf({ amount: "0" })).toBe(400);
    expect(await statusOf({ amount: "249.99" })).toBe(400);
    expect(await statusOf({ amount: "250.01" })).toBe(400);
    expect(order("r1").financial_status).toBe("pending");
    expect(ledger("r1")).toHaveLength(0);
  });

  it("marks a direct-transfer order paid with a manual ledger row in the same batch", async () => {
    seedOrder("r2", { total: 18500 });
    await pay("r2");
    const res = await record("r2", { amount: "185" });
    expect(res).toEqual({ paymentRecorded: true });

    const o = order("r2");
    expect(o).toMatchObject({
      status: "paid",
      financial_status: "paid",
      provider_name: "manual",
      payment_method: "bank_transfer",
    });
    expect(o.provider_charge_id).toMatch(/^manual:ptx_man_[0-9a-f]{24}$/);
    const rows = ledger("r2");
    expect(rows.map((r) => [r.kind, r.provider, r.status])).toEqual([
      ["charge", "promptpay_direct", "cancelled"],
      ["manual", "manual", "succeeded"],
    ]);
    expect(rows[1]).toMatchObject({
      method: "bank_transfer",
      provider_charge_id: o.provider_charge_id,
      reference: "KBANK-20261225-001",
      note: "Seen in the bank app",
      amount_satang: 18500,
      created_by: "admin-1",
    });
    expect(`manual:${rows[1].id}`).toBe(o.provider_charge_id);

    const audit = sqlite
      .prepare(
        `SELECT entity_id, metadata FROM audit_log WHERE action = 'order.payment_recorded'`,
      )
      .all() as Array<{ entity_id: string; metadata: string }>;
    expect(audit).toHaveLength(1);
    expect(audit[0].entity_id).toBe("r2");
    expect(JSON.parse(audit[0].metadata)).toMatchObject({
      method: "bank_transfer",
      amountSatang: 18500,
    });
    const events = sqlite
      .prepare(
        `SELECT provider, source, outcome FROM shop_payment_events WHERE order_id = 'r2'`,
      )
      .all();
    expect(events).toEqual([
      { provider: "manual", source: "admin", outcome: "recorded" },
    ]);
  });

  it("is idempotent per form nonce; a fresh form on a paid order is refused", async () => {
    seedOrder("r3");
    expect(await record("r3")).toEqual({ paymentRecorded: true });
    const paidAt = order("r3").paid_at;
    // Double submit of the same form: success, nothing new.
    expect(await record("r3")).toEqual({ paymentRecorded: true });
    // Two concurrent submits of the same form.
    const [a, b] = await Promise.all([record("r3"), record("r3")]);
    expect(a).toEqual({ paymentRecorded: true });
    expect(b).toEqual({ paymentRecorded: true });
    expect(ledger("r3").filter((r) => r.status === "succeeded")).toHaveLength(
      1,
    );
    expect(order("r3").paid_at).toBe(paidAt);
    // A second, different form: the order is no longer pending.
    const again = (await record("r3", { nonce: "nonce-bbbb-2222" })) as {
      status?: number;
    };
    expect(again.status).toBe(409);
    expect(ledger("r3")).toHaveLength(1);
  });

  it("two different forms racing: exactly one payment is recorded", async () => {
    seedOrder("r4");
    const results = await Promise.all([
      record("r4", { nonce: "nonce-race-0001" }),
      record("r4", { nonce: "nonce-race-0002" }),
    ]);
    const ok = results.filter(
      (r) => (r as { paymentRecorded?: boolean }).paymentRecorded,
    );
    expect(ok).toHaveLength(1);
    expect(ledger("r4").filter((r) => r.status === "succeeded")).toHaveLength(
      1,
    );
  });

  it("refuses an order a gateway already settled, and a cancelled order", async () => {
    seedOrder("r5", { status: "paid", charge: "ch_beam_1" });
    expect(((await record("r5")) as { status?: number }).status).toBe(409);
    seedOrder("r6", { status: "cancelled" });
    expect(((await record("r6")) as { status?: number }).status).toBe(409);
    expect(ledger("r5")).toHaveLength(0);
    expect(ledger("r6")).toHaveLength(0);
  });

  it("an offline refund is recorded without moving money", async () => {
    seedOrder("r7");
    await record("r7");
    const fd = {
      amount: "",
      kind: "refund_full",
      reason: "Customer returned the item",
      idempotencyKey: "refund-key-1",
    };
    const res = (await runAction("refund", "r7", "admin", fd)) as {
      success?: boolean;
    };
    expect(res.success).toBe(true);
    const adj = sqlite
      .prepare(
        `SELECT kind, amount_satang, provider_refund_id FROM shop_order_adjustments WHERE order_id = 'r7'`,
      )
      .all();
    expect(adj).toEqual([
      {
        kind: "refund_full",
        // Adjustments store refunds as negative satang.
        amount_satang: -25000,
        provider_refund_id: "offline:refund-key-1",
      },
    ]);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("payment settings page", () => {
  // The page posts PromptPay, slip and COD settings as one form; these
  // are the slip fields' defaults, so each case only states what it tests.
  const OTHER_SECTIONS = { retentionDays: "365", maxAgeHours: "72" };
  async function save(role: string, fields: Record<string, string>) {
    const fd = new FormData();
    for (const [k, v] of Object.entries({ ...OTHER_SECTIONS, ...fields }))
      fd.set(k, v);
    const url = new URL("http://localhost/admin/shop/payments");
    return settingsActions.save({
      request: new Request(url, { method: "POST", body: fd }),
      url,
      params: {},
      platform: { env: env() },
      locals: {
        user: { id: `${role}-1`, email: `${role}@example.com`, role },
        content: contentStub,
      },
    } as unknown as Parameters<typeof settingsActions.save>[0]);
  }
  const stored = () =>
    sqlite
      .prepare(`SELECT value FROM site_settings WHERE key = ?`)
      .get(PROMPTPAY_DIRECT_SETTINGS_KEY) as { value: string } | undefined;

  it("is admin-only", async () => {
    await expect(
      save("editor", { enabled: "on", promptpayId: "0812345678" }),
    ).rejects.toMatchObject({ status: 403 });
    expect(stored()).toBeUndefined();
  });

  it("validates the ID and the name, then saves; the audit log masks the ID", async () => {
    const bad = (await save("admin", {
      enabled: "on",
      promptpayId: "12345",
      accountName: "Shop",
    })) as { status?: number };
    expect(bad.status).toBe(400);
    const noName = (await save("admin", {
      enabled: "on",
      promptpayId: "0812345678",
      accountName: "",
    })) as { status?: number };
    expect(noName.status).toBe(400);
    expect(stored()).toBeUndefined();

    expect(
      await save("admin", {
        enabled: "on",
        promptpayId: "0812345678",
        accountName: "Example Shop",
        holdHours: "12",
      }),
    ).toEqual({ saved: true });
    expect(JSON.parse(stored()!.value)).toEqual({
      enabled: true,
      promptpayId: "0812345678",
      accountName: "Example Shop",
      holdHours: 12,
    });
    const audit = sqlite
      .prepare(
        `SELECT metadata FROM audit_log WHERE action = 'settings.update'`,
      )
      .get() as { metadata: string };
    expect(audit.metadata).not.toContain("0812345678");
    expect(JSON.parse(audit.metadata).promptpayId).toMatch(/5678$/);
  });

  it("saves nothing when another section is invalid (one form, all or nothing)", async () => {
    const r = (await save("admin", {
      enabled: "on",
      promptpayId: "0812345678",
      accountName: "Example Shop",
      codFee: "not money",
    })) as { status?: number; data?: { problems: { section: string }[] } };
    expect(r.status).toBe(400);
    expect(r.data?.problems.map((p) => p.section)).toEqual(["cod"]);
    expect(stored()).toBeUndefined();
  });

  it("an out-of-range hold falls back to the default", async () => {
    await save("admin", {
      promptpayId: "0812345678",
      accountName: "Shop",
      holdHours: "500",
    });
    expect(JSON.parse(stored()!.value).holdHours).toBe(24);
  });
});
