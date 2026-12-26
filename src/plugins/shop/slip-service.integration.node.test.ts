/**
 * Transfer-slip verification (0060) end to end against real SQLite with
 * every migration, a fake R2 bucket and MOCKED providers (no network, no
 * credentials):
 *
 *  - a provider-confirmed exact-total slip pays the order through the
 *    Record-payment path (auto-approve on), and only then;
 *  - amount mismatch, wrong receiver, provider down, no provider, no QR
 *    → the staff queue, order untouched;
 *  - a slip reused on another order is a hard block; the same slip sent
 *    twice for one order stores nothing new;
 *  - approve is idempotent (twice, or concurrently → one payment), a
 *    mismatch needs a note, a paid order books the slip as unapplied;
 *  - reject keeps the order pending and stores the customer's note;
 *  - only admins reach the queue and the images; images are private,
 *    no-store, and deleted after retention while reuse stays blocked;
 *  - the expiry sweep never cancels an order with a slip waiting.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { actions as queueActions } from "../../routes/(admin)/admin/shop/payments/slips/+page.server";
import { load as queueLoad } from "../../routes/(admin)/admin/shop/payments/slips/+page.server";
import { GET as imageGET } from "../../routes/(admin)/admin/shop/payments/slips/[id]/image/+server";
import { actions as orderActions } from "../../routes/(admin)/admin/shop/orders/[id]/+page.server";
import { crc16, parseSlipQr } from "./promptpay";
import { PROMPTPAY_DIRECT_SETTINGS_KEY } from "./promptpay-direct";
import { SLIP_SETTINGS_KEY } from "./slip-settings";
import {
  approveSlip,
  pruneSlipImages,
  rejectSlip,
  slipBucket,
  submitSlip,
} from "./slip-service.server";
import type { SlipLookup, SlipVerifier } from "./slip-verify";
import { OrderService } from "./order-service";

let sqlite: Database.Database;
let d1: D1Database;
let objects: Map<string, Uint8Array>;
let envExtra: Record<string, unknown>;

const contentStub = {
  listWebhooksByEvent: async () => [],
  // The shop plugin is on (endpoints repeat the plugin gate, #193).
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
} as unknown as import("$lib/server/content/types").ContentProvider;

function fakeBucket(store: Map<string, Uint8Array>): R2Bucket {
  return {
    put: async (key: string, value: Uint8Array) => {
      store.set(key, new Uint8Array(value));
      return {} as R2Object;
    },
    get: async (key: string) => {
      const v = store.get(key);
      if (!v) return null;
      return {
        body: new Blob([v as BlobPart]).stream(),
      } as unknown as R2ObjectBody;
    },
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as R2Bucket;
}

const env = () =>
  ({
    DB: d1,
    MEDIA_BUCKET: fakeBucket(objects),
    ...envExtra,
  }) as unknown as App.Platform["env"];

const ctx = () => ({
  env: env(),
  content: contentStub,
  url: new URL("http://localhost/"),
  request: new Request("http://localhost/"),
});

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const NOW = new Date();

/** A real-shaped slip QR (`<bank>:<transRef>`), valid CRC. */
function slipQr(ref: string, bank = "014"): string {
  const tlv = (t: string, v: string) =>
    t + String(v.length).padStart(2, "0") + v;
  const inner = tlv("00", "000001") + tlv("01", bank) + tlv("02", ref);
  const body = tlv("00", inner) + tlv("51", "TH") + "9104";
  return body + crc16(body);
}

/**
 * A mocked provider answering with fixed facts (or an outage). Its
 * transRef echoes the QR's unless `transRef` says otherwise; `during`
 * runs inside the lookup (to simulate a concurrent submission).
 */
function provider(
  answer:
    | Partial<{
        amount: number;
        receiver: string | null;
        at: Date;
        transRef: string | null;
        during: () => void;
      }>
    | "down"
    | "not_found",
): SlipVerifier & { calls: number } {
  const v = {
    name: "easyslip" as const,
    calls: 0,
    async lookup(payload: string): Promise<SlipLookup> {
      v.calls++;
      if (answer === "down")
        return { status: "unavailable", detail: "easyslip timeout" };
      if (answer === "not_found") return { status: "not_found" };
      answer.during?.();
      return {
        status: "found",
        facts: {
          transRef:
            answer.transRef === undefined
              ? (parseSlipQr(payload)?.transRef ?? null)
              : answer.transRef,
          amountSatang: answer.amount ?? 25000,
          at: answer.at ?? new Date(NOW.getTime() - 5 * 60_000),
          receiverProxy:
            answer.receiver === undefined ? "08xxxxxx78" : answer.receiver,
          duplicate: false,
        },
      };
    },
  };
  return v;
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  objects = new Map();
  envExtra = {};
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected network call");
    }),
  );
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
  sqlite
    .prepare(`INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)`)
    .run(
      PROMPTPAY_DIRECT_SETTINGS_KEY,
      JSON.stringify({
        enabled: true,
        promptpayId: "081-234-5678",
        accountName: "Example Shop",
        holdHours: 24,
      }),
    );
  slipSettings({ uploadsEnabled: true, autoApprove: true });
});
afterEach(() => vi.unstubAllGlobals());

function slipSettings(v: Record<string, unknown>) {
  sqlite
    .prepare(`INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)`)
    .run(SLIP_SETTINGS_KEY, JSON.stringify(v));
}

function seedOrder(
  id: string,
  opts: {
    status?: string;
    provider?: string;
    total?: number;
    updatedAt?: string;
  } = {},
) {
  const status = opts.status ?? "pending";
  const created = new Date(NOW.getTime() - 60 * 60_000).toISOString();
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
      opts.provider ?? "promptpay_direct",
      `ppd_KP-2026-${id}`,
      opts.total ?? 25000,
      opts.total ?? 25000,
      status === "paid" ? created : null,
      created,
      opts.updatedAt ?? created,
    );
  // The attempt checkout/pay opened.
  sqlite
    .prepare(
      `INSERT INTO shop_payment_transactions
         (id, order_id, kind, provider, method, provider_ref, reference, status,
          amount_satang, created_at, updated_at)
       VALUES (?, ?, 'charge', 'promptpay_direct', 'promptpay', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `ptx_open_${id}`,
      id,
      `ppd_KP-2026-${id}`,
      `KP-2026-${id}`,
      status === "pending" ? "pending" : "cancelled",
      opts.total ?? 25000,
      created,
      created,
    );
}

const orderRow = (id: string) =>
  sqlite
    .prepare(
      `SELECT status, financial_status, provider_name, payment_method FROM shop_orders WHERE id = ?`,
    )
    .get(id) as Record<string, string | null>;
const moneyRows = (id: string) =>
  sqlite
    .prepare(
      `SELECT id, kind, provider, method, reference, status, amount_satang, created_by, note
         FROM shop_payment_transactions
        WHERE order_id = ? AND status IN ('succeeded','unapplied') ORDER BY created_at, rowid`,
    )
    .all(id) as Array<Record<string, string | number | null>>;
const checks = (id: string) =>
  sqlite
    .prepare(
      `SELECT * FROM shop_slip_checks WHERE order_id = ? ORDER BY created_at, rowid`,
    )
    .all(id) as Array<Record<string, string | number | null>>;
const getOrder = (id: string) =>
  sqlite
    .prepare(
      `SELECT id, order_number AS orderNumber, status, financial_status AS financialStatus,
              provider_name AS providerName, provider_charge_id AS providerChargeId,
              total_satang AS totalSatang, created_at AS createdAt
         FROM shop_orders WHERE id = ?`,
    )
    .get(id) as never;

const submit = (
  orderId: string,
  qr: string | null,
  verifier: SlipVerifier | null,
  image: Uint8Array = JPEG,
) =>
  submitSlip(ctx(), {
    order: getOrder(orderId),
    source: "customer",
    image: { bytes: image },
    qrText: qr,
    actorId: null,
    verifier,
  });

describe("submit → auto-approve", () => {
  it("an exact-total slip the provider confirmed pays the order once, via the Record-payment path", async () => {
    seedOrder("a1");
    const res = await submit("a1", slipQr("REF000001"), provider({}));
    expect(res).toMatchObject({
      ok: true,
      status: "approved",
      paymentRecorded: true,
    });
    expect(orderRow("a1")).toMatchObject({
      status: "paid",
      financial_status: "paid",
      payment_method: "promptpay",
    });
    expect(moneyRows("a1")).toEqual([
      expect.objectContaining({
        kind: "manual",
        provider: "manual",
        method: "promptpay",
        reference: "slip:014:REF000001",
        status: "succeeded",
        amount_satang: 25000,
        created_by: "system:slip-easyslip",
      }),
    ]);
    const [c] = checks("a1");
    expect(c).toMatchObject({
      status: "approved",
      approved_via: "provider",
      trans_ref: "014:REF000001",
      slip_amount_satang: 25000,
      provider: "easyslip",
      provider_status: "verified",
      slip_mime: "image/jpeg",
    });
    expect(c.slip_r2_key).toBe(`private/slips/a1/${c.id}`);
    expect(objects.has(c.slip_r2_key as string)).toBe(true);
    // The superseded QR attempt is closed, never double-counted.
    expect(
      sqlite
        .prepare(
          `SELECT status FROM shop_payment_transactions WHERE id = 'ptx_open_a1'`,
        )
        .get(),
    ).toEqual({ status: "cancelled" });
  });

  it("auto-approve off → the same slip waits for staff", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("a2");
    const res = await submit("a2", slipQr("REF000002"), provider({}));
    expect(res).toMatchObject({ ok: true, status: "needs_review" });
    expect(orderRow("a2").financial_status).toBe("pending");
    expect(moneyRows("a2")).toHaveLength(0);
  });
});

describe("submit → staff queue (order untouched)", () => {
  it.each([
    ["short amount", { amount: 24999 }, "mismatch", { amount: "short" }],
    ["over amount", { amount: 25001 }, "mismatch", { amount: "over" }],
    [
      "wrong receiver",
      { receiver: "09xxxxxx11" },
      "mismatch",
      { receiver: "mismatch" },
    ],
    [
      "hidden receiver",
      { receiver: null },
      "needs_review",
      { receiver: "unknown" },
    ],
  ] as const)("%s", async (_label, answer, status, check) => {
    seedOrder("q1");
    const res = await submit("q1", slipQr("REF000010"), provider(answer));
    expect(res).toMatchObject({ ok: true, status });
    expect(orderRow("q1").financial_status).toBe("pending");
    expect(moneyRows("q1")).toHaveLength(0);
    expect(JSON.parse(checks("q1")[0].checks_json as string)).toMatchObject(
      check,
    );
  });

  it("provider down → needs_review with the reason, never a rejection", async () => {
    seedOrder("q2");
    const res = await submit("q2", slipQr("REF000011"), provider("down"));
    expect(res).toMatchObject({ ok: true, status: "needs_review" });
    expect(checks("q2")[0]).toMatchObject({
      provider_status: "unavailable",
      provider_note: "easyslip timeout",
    });
  });

  it("the bank has no such transfer → mismatch", async () => {
    seedOrder("q3");
    expect(
      await submit("q3", slipQr("REF000012"), provider("not_found")),
    ).toMatchObject({
      status: "mismatch",
    });
  });

  it("no provider configured, or no readable QR → needs_review; the provider is not called without a QR", async () => {
    seedOrder("q4");
    expect(await submit("q4", slipQr("REF000013"), null)).toMatchObject({
      status: "needs_review",
    });
    expect(checks("q4")[0]).toMatchObject({
      provider_status: "not_configured",
      provider: null,
    });
    seedOrder("q5");
    const p = provider({});
    expect(await submit("q5", "", p)).toMatchObject({ status: "needs_review" });
    expect(p.calls).toBe(0);
    expect(checks("q5")[0]).toMatchObject({
      provider_status: "skipped",
      trans_ref: null,
    });
  });
});

describe("refusals before anything is stored", () => {
  it("only a pending direct-PromptPay order takes a slip", async () => {
    seedOrder("r1", { provider: "beam" });
    seedOrder("r2", { status: "paid" });
    seedOrder("r3", { status: "cancelled" });
    for (const id of ["r1", "r2", "r3"]) {
      expect(await submit(id, slipQr("REF000020"), provider({}))).toEqual({
        ok: false,
        reason: "not_payable",
      });
    }
    expect(objects.size).toBe(0);
  });

  it("images only (magic bytes), at most 5 MB", async () => {
    seedOrder("r4");
    expect(
      await submit("r4", "", null, new TextEncoder().encode("<svg onload=x>")),
    ).toEqual({ ok: false, reason: "invalid_image" });
    const big = new Uint8Array(5 * 1024 * 1024 + 1);
    big.set(JPEG);
    expect(await submit("r4", "", null, big)).toEqual({
      ok: false,
      reason: "too_large",
    });
    expect(objects.size).toBe(0);
    expect(checks("r4")).toHaveLength(0);
  });

  it("a public media domain without SLIP_BUCKET → uploads refused (never public)", async () => {
    envExtra = { MEDIA_PUBLIC_BASE_URL: "https://cdn.example.com" };
    seedOrder("r5");
    expect(slipBucket(env())).toBeNull();
    expect(await submit("r5", "", null)).toEqual({
      ok: false,
      reason: "storage_unavailable",
    });
    // A dedicated private bucket makes it work again.
    const priv = new Map<string, Uint8Array>();
    envExtra = {
      MEDIA_PUBLIC_BASE_URL: "https://cdn.example.com",
      SLIP_BUCKET: fakeBucket(priv),
    };
    expect(await submit("r5", "", null)).toMatchObject({ ok: true });
    expect(priv.size).toBe(1);
    expect(objects.size).toBe(0);
  });
});

describe("reuse and duplicate uploads", () => {
  it("a slip already used on another order is a hard block, never approvable", async () => {
    seedOrder("u1");
    seedOrder("u2");
    await submit("u1", slipQr("REF000030"), provider({}));
    expect(orderRow("u1").financial_status).toBe("paid");
    const p = provider({});
    const res = await submit("u2", slipQr("REF000030"), p);
    expect(res).toMatchObject({ ok: true, status: "duplicate" });
    expect(p.calls).toBe(0);
    const dup = checks("u2")[0];
    expect(dup.duplicate_of_payment).toBeTruthy();
    expect(
      await approveSlip(ctx(), {
        checkId: dup.id as string,
        actorId: "admin-1",
        note: "x",
        via: "staff",
      }),
    ).toEqual({ ok: false, reason: "state" });
    expect(orderRow("u2").financial_status).toBe("pending");
  });

  it("a slip waiting on another order blocks too (live check)", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("u3");
    seedOrder("u4");
    await submit("u3", slipQr("REF000031"), null);
    expect(await submit("u4", slipQr("REF000031"), null)).toMatchObject({
      status: "duplicate",
    });
  });

  it("the same slip twice for one order stores nothing new", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("u5");
    const first = await submit("u5", slipQr("REF000032"), provider({}));
    const p = provider({});
    const again = await submit("u5", slipQr("REF000032"), p);
    expect(again).toMatchObject({ ok: true, existing: true });
    expect(first.ok && again.ok && again.checkId === first.checkId).toBe(true);
    expect(checks("u5")).toHaveLength(1);
    expect(objects.size).toBe(1);
    expect(p.calls).toBe(0);
  });

  it("a re-cased ref in an edited QR is still the same slip (one transfer, one order)", async () => {
    seedOrder("v1");
    seedOrder("v2");
    // The provider resolves both to the bank's canonical ref.
    const canonical = { transRef: "REF000040" };
    expect(
      await submit("v1", slipQr("REF000040"), provider(canonical)),
    ).toMatchObject({ status: "approved", paymentRecorded: true });
    const p = provider(canonical);
    const res = await submit("v2", slipQr("ref000040"), p);
    expect(res).toMatchObject({ ok: true, status: "duplicate" });
    expect(p.calls).toBe(0);
    expect(orderRow("v2").financial_status).toBe("pending");
    expect(moneyRows("v2")).toHaveLength(0);
  });

  it("another bank code in an edited QR is still the same slip", async () => {
    seedOrder("v3");
    seedOrder("v4");
    await submit("v3", slipQr("REF000041", "014"), provider({}));
    expect(orderRow("v3").financial_status).toBe("paid");
    const res = await submit("v4", slipQr("REF000041", "002"), provider({}));
    expect(res).toMatchObject({ ok: true, status: "duplicate" });
    expect(orderRow("v4").financial_status).toBe("pending");
  });

  it("a provider confirmation of another ref than the QR's never auto-approves", async () => {
    seedOrder("v5");
    const res = await submit(
      "v5",
      slipQr("REF000042"),
      provider({ transRef: "OTHER0000042" }),
    );
    expect(res).toMatchObject({ ok: true, status: "needs_review" });
    expect(checks("v5")[0]).toMatchObject({ provider_note: "ref_mismatch" });
    expect(orderRow("v5").financial_status).toBe("pending");
    expect(moneyRows("v5")).toHaveLength(0);
  });

  it("two submissions of one transfer racing through the lookup: neither pays on its own", async () => {
    seedOrder("v6");
    seedOrder("v7");
    // While v7's slip is at the provider, the same transfer (another bank
    // code, so the unique index does not catch it) lands on v6.
    const res = await submit(
      "v7",
      slipQr("REF000043", "014"),
      provider({
        during: () =>
          sqlite
            .prepare(
              `INSERT INTO shop_slip_checks
                 (id, order_id, source, trans_ref, expected_satang, provider_status, status, created_at, updated_at)
               VALUES ('slp_race', 'v6', 'customer', '002:REF000043', 25000, 'not_configured', 'needs_review', 'now', 'now')`,
            )
            .run(),
      }),
    );
    expect(res).toMatchObject({ ok: true, status: "needs_review" });
    expect(checks("v7")[0]).toMatchObject({ provider_note: "possible_reuse" });
    expect(orderRow("v7").financial_status).toBe("pending");
    expect(moneyRows("v7")).toHaveLength(0);
  });

  it("the ledger refuses a second applied payment for the same slip ref", () => {
    seedOrder("u6");
    seedOrder("u7");
    const ins = (id: string, order: string) =>
      sqlite
        .prepare(
          `INSERT INTO shop_payment_transactions
             (id, order_id, kind, provider, reference, status, amount_satang, created_at, updated_at)
           VALUES (?, ?, 'manual', 'manual', 'slip:014:REF000033', 'succeeded', 100, 'now', 'now')`,
        )
        .run(id, order);
    ins("ptx_s1", "u6");
    expect(() => ins("ptx_s2", "u7")).toThrow(/UNIQUE/);
  });

  it("a rejected slip can be sent again (it no longer blocks)", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("u8");
    const first = await submit("u8", slipQr("REF000034"), null);
    if (!first.ok) throw new Error("submit failed");
    expect(
      await rejectSlip(d1, {
        checkId: first.checkId,
        actorId: "admin-1",
        customerNote: "Blurry",
      }),
    ).toEqual({ ok: true });
    expect(await submit("u8", slipQr("REF000034"), null)).toMatchObject({
      ok: true,
      status: "needs_review",
    });
    expect(checks("u8")).toHaveLength(2);
  });
});

describe("staff decisions", () => {
  async function queued(
    id: string,
    answer: Parameters<typeof provider>[0] = "down",
  ) {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder(id);
    const res = await submit(
      id,
      slipQr(`REF${id.padStart(6, "0")}`),
      provider(answer),
    );
    if (!res.ok) throw new Error("submit failed");
    return res.checkId;
  }

  it("approve twice → one payment", async () => {
    const checkId = await queued("s1");
    const a = await approveSlip(ctx(), {
      checkId,
      actorId: "admin-1",
      note: null,
      via: "staff",
    });
    const b = await approveSlip(ctx(), {
      checkId,
      actorId: "admin-1",
      note: null,
      via: "staff",
    });
    expect(a).toMatchObject({ ok: true });
    expect(b).toMatchObject({ ok: true, already: true });
    expect(moneyRows("s1")).toHaveLength(1);
    expect(moneyRows("s1")[0]).toMatchObject({
      created_by: "admin-1",
      amount_satang: 25000,
    });
    expect(checks("s1")[0]).toMatchObject({
      status: "approved",
      approved_via: "staff",
      decided_by: "admin-1",
    });
  });

  it("concurrent approves → one payment", async () => {
    const checkId = await queued("s2");
    const results = await Promise.all(
      [1, 2, 3].map(() =>
        approveSlip(ctx(), {
          checkId,
          actorId: "admin-1",
          note: null,
          via: "staff",
        }),
      ),
    );
    expect(results.every((r) => r.ok)).toBe(true);
    expect(moneyRows("s2")).toHaveLength(1);
    expect(orderRow("s2").financial_status).toBe("paid");
  });

  it("a mismatch needs a staff note", async () => {
    const checkId = await queued("s3", { amount: 1 });
    expect(checks("s3")[0].status).toBe("mismatch");
    expect(
      await approveSlip(ctx(), {
        checkId,
        actorId: "admin-1",
        note: " ",
        via: "staff",
      }),
    ).toEqual({ ok: false, reason: "note_required" });
    expect(
      await approveSlip(ctx(), {
        checkId,
        actorId: "admin-1",
        note: "Rest paid in cash",
        via: "staff",
      }),
    ).toMatchObject({ ok: true });
    // Approval records the order total (staff confirm it arrived).
    expect(moneyRows("s3")[0]).toMatchObject({
      amount_satang: 25000,
      note: "Rest paid in cash",
    });
  });

  it("on an order paid another way, approving books the slip as unapplied (refund due), with a coded note", async () => {
    const checkId = await queued("s4", { amount: 25000, receiver: null });
    // Staff recorded the transfer by hand meanwhile.
    const fd = new FormData();
    for (const [k, v] of Object.entries({
      method: "bank_transfer",
      amount: "250.00",
      reference: "slip:typed-ref",
      nonce: "nonce-s4-000001",
    }))
      fd.set(k, v);
    const url = new URL("http://localhost/admin/shop/orders/s4");
    await orderActions.recordPayment({
      request: new Request(url, { method: "POST", body: fd }),
      url,
      params: { id: "s4" },
      platform: { env: env() },
      locals: { user: { id: "admin-1", role: "admin" }, content: contentStub },
    } as never);
    expect(orderRow("s4").financial_status).toBe("paid");
    // A typed reference can never pose as a verified slip.
    expect(moneyRows("s4")[0].reference).toBe("typed-ref");

    expect(
      await approveSlip(ctx(), {
        checkId,
        actorId: "admin-1",
        note: null,
        via: "staff",
      }),
    ).toEqual({ ok: false, reason: "note_required" });
    const res = await approveSlip(ctx(), {
      checkId,
      actorId: "admin-1",
      note: "Customer paid twice",
      via: "staff",
    });
    expect(res).toMatchObject({ ok: true, unapplied: true });
    const rows = moneyRows("s4");
    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      status: "unapplied",
      amount_satang: 25000,
      note: "ux:slip_not_payable;status=paid",
    });
    // The provider path never books money on a non-pending order.
    expect(checks("s4")[0].status).toBe("approved");
  });

  it("reject keeps the order pending and needs a message for the customer", async () => {
    const checkId = await queued("s5");
    expect(
      await rejectSlip(d1, { checkId, actorId: "admin-1", customerNote: "  " }),
    ).toEqual({ ok: false, reason: "note_required" });
    expect(
      await rejectSlip(d1, {
        checkId,
        actorId: "admin-1",
        customerNote: "Amount is short",
      }),
    ).toEqual({ ok: true });
    expect(checks("s5")[0]).toMatchObject({
      status: "rejected",
      customer_note: "Amount is short",
    });
    expect(orderRow("s5").financial_status).toBe("pending");
    expect(
      await approveSlip(ctx(), {
        checkId,
        actorId: "admin-1",
        note: "x",
        via: "staff",
      }),
    ).toEqual({ ok: false, reason: "state" });
  });
});

describe("permissions", () => {
  const event = (role: string | null, fields: Record<string, string> = {}) => {
    const fd = new FormData();
    for (const [k, v] of Object.entries(fields)) fd.set(k, v);
    const url = new URL("http://localhost/admin/shop/payments/slips");
    return {
      request: new Request(url, { method: "POST", body: fd }),
      url,
      params: {},
      platform: { env: env() },
      locals: {
        user: role ? { id: `${role}-1`, role } : null,
        content: contentStub,
      },
    } as never;
  };

  it("editors and anonymous users cannot see, approve, reject or delete", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("p1");
    const res = await submit("p1", slipQr("REF000050"), null);
    if (!res.ok) throw new Error("submit failed");
    const fields = { checkId: res.checkId, note: "x", customerNote: "x" };
    for (const name of ["approve", "reject", "deleteImage"] as const) {
      await expect(
        queueActions[name](event("editor", fields)),
      ).rejects.toMatchObject({
        status: 403,
      });
      await expect(
        queueActions[name](event(null, fields)),
      ).rejects.toMatchObject({
        status: 302,
      });
    }
    await expect(queueLoad(event("editor") as never)).rejects.toMatchObject({
      status: 403,
    });
    expect(checks("p1")[0]).toMatchObject({ status: "needs_review" });
    expect(objects.size).toBe(1);

    const img = (role: string | null) =>
      imageGET({
        params: { id: res.checkId },
        platform: { env: env() },
        locals: {
          user: role ? { id: `${role}-1`, role } : null,
          content: contentStub,
        },
      } as never);
    await expect(img("editor")).rejects.toMatchObject({ status: 403 });
    await expect(img(null)).rejects.toMatchObject({ status: 302 });
    const ok = await img("admin");
    expect(ok.status).toBe(200);
    expect(ok.headers.get("cache-control")).toBe("private, no-store");
    expect(ok.headers.get("content-type")).toBe("image/jpeg");
    expect(new Uint8Array(await ok.arrayBuffer())).toEqual(JPEG);
  });

  it("admins approve through the queue action (audit-logged)", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    seedOrder("p2");
    const res = await submit("p2", slipQr("REF000051"), null);
    if (!res.ok) throw new Error("submit failed");
    expect(
      await queueActions.approve(event("admin", { checkId: res.checkId })),
    ).toEqual({
      checkId: res.checkId,
      done: "approved",
    });
    expect(orderRow("p2").financial_status).toBe("paid");
    expect(
      sqlite
        .prepare(`SELECT action FROM audit_log WHERE entity_id = ?`)
        .all(res.checkId),
    ).toEqual([{ action: "order.slip_approved" }]);
  });
});

describe("retention and expiry", () => {
  it("old images are deleted; the ref keeps blocking reuse", async () => {
    slipSettings({
      uploadsEnabled: true,
      autoApprove: false,
      retentionDays: 30,
    });
    seedOrder("t1");
    seedOrder("t2");
    const res = await submit("t1", slipQr("REF000060"), null);
    if (!res.ok) throw new Error("submit failed");
    expect(objects.size).toBe(1);
    expect(
      await pruneSlipImages(env(), new Date(NOW.getTime() + 29 * 86_400_000)),
    ).toBe(0);
    expect(
      await pruneSlipImages(env(), new Date(NOW.getTime() + 31 * 86_400_000)),
    ).toBe(1);
    expect(objects.size).toBe(0);
    expect(checks("t1")[0]).toMatchObject({
      slip_r2_key: null,
      trans_ref: "014:REF000060",
    });
    expect(checks("t1")[0].slip_deleted_at).toBeTruthy();
    expect(await submit("t2", slipQr("REF000060"), null)).toMatchObject({
      status: "duplicate",
    });
  });

  it("the expiry sweep never cancels an order with a slip waiting", async () => {
    slipSettings({ uploadsEnabled: true, autoApprove: false });
    const old = new Date(NOW.getTime() - 72 * 3_600_000).toISOString();
    seedOrder("e1", { updatedAt: old });
    seedOrder("e2", { updatedAt: old });
    await submit("e1", slipQr("REF000070"), null);
    const cancelled = await new OrderService(d1).expireStalePendingOrders(NOW);
    expect(cancelled).toBe(1);
    expect(orderRow("e1").status).toBe("pending");
    expect(orderRow("e2").status).toBe("cancelled");
  });
});
