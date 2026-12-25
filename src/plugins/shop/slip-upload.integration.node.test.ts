/**
 * Customer transfer-slip upload on the order page (PR 6), end to end
 * through the page's `uploadSlip` action and `load`, against real SQLite
 * with every migration, a fake R2 bucket and a MOCKED slip provider (the
 * only fetch allowed is a canned EasySlip answer; no credentials).
 *
 *  - a stranger (no order email, no cookie, not the buyer) gets the same
 *    404 as a missing order, and nothing is stored or counted against
 *    the buyer;
 *  - uploads off, not direct PromptPay, already paid → refused;
 *  - oversize (declared or real), not an image, no file → refused before
 *    storage;
 *  - no QR → stored and queued for staff, order untouched;
 *  - per-IP and per-order rate limits;
 *  - the same slip twice → one check; a slip used on another order →
 *    "already used";
 *  - a provider-confirmed exact-total slip pays the order (auto-approve);
 *  - the page shows the customer a safe state (never the provider's
 *    findings) and the shop's message on a rejected slip.
 */
import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  actions as pageActions,
  load as pageLoad,
} from "../../routes/(www)/[locale]/order/[orderNumber]/+page.server";
import { crc16 } from "./promptpay";
import { PROMPTPAY_DIRECT_SETTINGS_KEY } from "./promptpay-direct";
import { SLIP_MAX_BYTES, SLIP_SETTINGS_KEY } from "./slip-settings";
import { rejectSlip } from "./slip-service.server";

vi.mock("$app/environment", () => ({ dev: false }));

let sqlite: Database.Database;
let d1: D1Database;
let objects: Map<string, Uint8Array>;
let envExtra: Record<string, unknown>;
let providerCalls: number;
let providerAnswer: unknown;

const contentStub = {
  listWebhooksByEvent: async () => [],
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
} as unknown as import("$lib/server/content/types").ContentProvider;

function fakeBucket(store: Map<string, Uint8Array>): R2Bucket {
  return {
    put: async (key: string, value: Uint8Array) => {
      store.set(key, new Uint8Array(value));
      return {} as R2Object;
    },
    get: async () => null,
    delete: async (key: string) => {
      store.delete(key);
    },
  } as unknown as R2Bucket;
}

const env = () =>
  ({
    DB: d1,
    MEDIA_BUCKET: fakeBucket(objects),
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    ...envExtra,
  }) as unknown as App.Platform["env"];

const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const NOW = new Date();

function slipQr(ref: string, bank = "014"): string {
  const tlv = (t: string, v: string) =>
    t + String(v.length).padStart(2, "0") + v;
  const inner = tlv("00", "000001") + tlv("01", bank) + tlv("02", ref);
  const body = tlv("00", inner) + tlv("51", "TH") + "9104";
  return body + crc16(body);
}

function easySlipBody(
  amountBaht: number,
  transRef: string,
  receiver = "08xxxxxx78",
) {
  return {
    success: true,
    data: {
      isDuplicate: false,
      rawSlip: {
        transRef,
        date: new Date(NOW.getTime() - 5 * 60_000).toISOString(),
        amount: { amount: amountBaht },
        receiver: { account: { proxy: { account: receiver } } },
      },
    },
  };
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  objects = new Map();
  envExtra = {};
  providerCalls = 0;
  providerAnswer = null;
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.startsWith("https://api.easyslip.com/") && providerAnswer) {
        providerCalls++;
        return new Response(JSON.stringify(providerAnswer), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      throw new Error(`unexpected network call: ${url}`);
    }),
  );
  setSetting(PROMPTPAY_DIRECT_SETTINGS_KEY, {
    enabled: true,
    promptpayId: "081-234-5678",
    accountName: "Example Shop",
    holdHours: 24,
  });
  setSetting(SLIP_SETTINGS_KEY, { uploadsEnabled: true, autoApprove: true });
  seedOrder("A");
  seedOrder("B");
});
afterEach(() => vi.unstubAllGlobals());

function setSetting(key: string, v: unknown) {
  sqlite
    .prepare(`INSERT OR REPLACE INTO site_settings (key, value) VALUES (?, ?)`)
    .run(key, JSON.stringify(v));
}

function seedOrder(
  id: string,
  opts: { status?: string; provider?: string; total?: number } = {},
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
      created,
    );
  sqlite
    .prepare(
      `INSERT INTO shop_payment_transactions
         (id, order_id, kind, provider, method, provider_ref, reference, status,
          amount_satang, created_at, updated_at)
       VALUES (?, ?, 'charge', ?, 'promptpay', ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `ptx_open_${id}`,
      id,
      opts.provider ?? "promptpay_direct",
      `ppd_KP-2026-${id}`,
      `KP-2026-${id}`,
      status === "pending" ? "pending" : "cancelled",
      opts.total ?? 25000,
      created,
      created,
    );
}

const cookieJar = () =>
  ({
    get: () => undefined,
    getAll: () => [],
    set: () => {},
    delete: () => {},
    serialize: () => "",
  }) as never;

/** Call the page's uploadSlip action like a browser would. */
async function upload(
  order: string,
  opts: {
    file?: Blob | null;
    qr?: string;
    email?: string | null;
    ip?: string;
    contentLength?: string;
  } = {},
) {
  const fd = new FormData();
  if (opts.file !== null)
    fd.set("slip", opts.file ?? new Blob([JPEG]), "slip.jpg");
  fd.set("qr", opts.qr ?? "");
  const email = opts.email === undefined ? "buyer@example.com" : opts.email;
  if (email) fd.set("email", email);
  const url = new URL(`http://localhost/th/order/KP-2026-${order}?/uploadSlip`);
  const headers: Record<string, string> = {
    "cf-connecting-ip": opts.ip ?? "203.0.113.7",
  };
  if (opts.contentLength) headers["content-length"] = opts.contentLength;
  const request = new Request(url, { method: "POST", body: fd, headers });
  const res = await pageActions.uploadSlip({
    request,
    url,
    params: { locale: "th", orderNumber: `KP-2026-${order}` },
    platform: { env: env() },
    locals: { user: null, content: contentStub },
    cookies: cookieJar(),
  } as never);
  // fail() returns an ActionFailure { status, data }; success is the data.
  const r = res as { status?: number; data?: Record<string, unknown> };
  const out: { status: number } & Record<string, unknown> =
    r && typeof r.status === "number" && r.data
      ? { status: r.status, ...r.data }
      : { status: 200, ...(res as Record<string, unknown>) };
  return out;
}

async function view(order: string) {
  const url = new URL(
    `http://localhost/th/order/KP-2026-${order}?email=buyer@example.com`,
  );
  const data = (await pageLoad({
    params: { locale: "th", orderNumber: `KP-2026-${order}` },
    platform: { env: env() },
    url,
    cookies: cookieJar(),
    locals: { user: null, content: contentStub },
    request: new Request(url),
  } as never)) as {
    slip: {
      canUpload: boolean;
      latest: { state: string; message: string | null } | null;
    } | null;
    accessEmail: string | null;
  };
  return data;
}

const checks = (order: string) =>
  sqlite
    .prepare(`SELECT * FROM shop_slip_checks WHERE order_id = ?`)
    .all(order) as Array<Record<string, unknown>>;
const orderStatus = (order: string) =>
  (
    sqlite
      .prepare(`SELECT status FROM shop_orders WHERE id = ?`)
      .get(order) as { status: string }
  ).status;

describe("access", () => {
  it("a stranger gets the same 404 as a missing order; nothing stored or counted", async () => {
    const r = await upload("A", { email: "someone@else.example" });
    expect(r.status).toBe(404);
    const none = await upload("A", { email: null });
    expect(none.status).toBe(404);
    const missing = await upload("ZZZ");
    expect(missing.status).toBe(404);
    expect(checks("A")).toHaveLength(0);
    expect(objects.size).toBe(0);
    // The per-order counter was never touched: the buyer can still send.
    const rows = sqlite
      .prepare(
        `SELECT count(*) AS n FROM shop_rate_limits WHERE key LIKE 'slip-upload-order:%'`,
      )
      .get() as { n: number };
    expect(rows.n).toBe(0);
    const ok = await upload("A");
    expect(ok.status).toBe(200);
  });

  it("uploads switched off, a gateway order, or a paid order are refused", async () => {
    setSetting(SLIP_SETTINGS_KEY, { uploadsEnabled: false });
    expect((await upload("A")).slipError).toBe("disabled");
    setSetting(SLIP_SETTINGS_KEY, { uploadsEnabled: true });
    seedOrder("G", { provider: "beam" });
    expect((await upload("G")).slipError).toBe("not_payable");
    seedOrder("P", { status: "paid" });
    expect((await upload("P")).slipError).toBe("not_payable");
    expect(objects.size).toBe(0);
  });

  it("no private storage (public media domain, no SLIP_BUCKET) → refused, nothing stored", async () => {
    envExtra = { MEDIA_PUBLIC_BASE_URL: "https://media.example.com" };
    const r = await upload("A");
    expect(r).toMatchObject({ status: 503, slipError: "storage_unavailable" });
    expect(objects.size).toBe(0);
    expect((await view("A")).slip?.canUpload).toBe(false);
  });
});

describe("file limits", () => {
  it("a declared body over the limit is refused before it is read", async () => {
    const r = await upload("A", {
      contentLength: String(SLIP_MAX_BYTES + 1024 * 1024),
    });
    expect(r).toMatchObject({ status: 413, slipError: "too_large" });
    expect(checks("A")).toHaveLength(0);
  });

  it("a real file over 5 MB is refused", async () => {
    const big = new Uint8Array(SLIP_MAX_BYTES + 1);
    big.set(JPEG);
    const r = await upload("A", { file: new Blob([big]) });
    expect(r).toMatchObject({ status: 413, slipError: "too_large" });
    expect(objects.size).toBe(0);
  });

  it("not an image (sniffed, whatever the name) and no file are refused", async () => {
    const pdf = new TextEncoder().encode("%PDF-1.7 not an image");
    expect(await upload("A", { file: new Blob([pdf]) })).toMatchObject({
      status: 400,
      slipError: "invalid_image",
    });
    expect(await upload("A", { file: null })).toMatchObject({
      status: 400,
      slipError: "missing_file",
    });
    expect(objects.size).toBe(0);
  });
});

describe("outcomes", () => {
  it("no QR → stored privately and queued for staff, order untouched", async () => {
    const r = await upload("A");
    expect(r).toMatchObject({
      status: 200,
      slipSent: "checking",
      slipPaid: false,
    });
    const [c] = checks("A");
    expect(c).toMatchObject({ source: "customer", status: "needs_review" });
    expect(String(c.slip_r2_key)).toMatch(/^private\/slips\/A\//);
    expect(objects.has(String(c.slip_r2_key))).toBe(true);
    expect(orderStatus("A")).toBe("pending");
  });

  it("the same slip twice → one check; the same slip on another order → already used", async () => {
    const qr = slipQr("2026122501");
    await upload("A", { qr });
    const again = await upload("A", { qr });
    expect(again).toMatchObject({ status: 200, slipSent: "checking" });
    expect(checks("A")).toHaveLength(1);
    expect(objects.size).toBe(1);
    const other = await upload("B", { qr });
    expect(other).toMatchObject({ status: 200, slipSent: "already_used" });
    expect(orderStatus("B")).toBe("pending");
  });

  it("a provider-confirmed exact-total slip pays the order (auto-approve on)", async () => {
    envExtra = {
      SLIP_VERIFY_PROVIDER: "easyslip",
      SLIP_VERIFY_API_KEY: "test-key-not-real",
    };
    providerAnswer = easySlipBody(250, "2026122502");
    const r = await upload("A", { qr: slipQr("2026122502") });
    expect(providerCalls).toBe(1);
    expect(r).toMatchObject({
      status: 200,
      slipSent: "approved",
      slipPaid: true,
    });
    expect(orderStatus("A")).toBe("paid");
    // Paid: the page shows the normal paid state, no slip form.
    expect((await view("A")).slip?.canUpload ?? false).toBe(false);
  });

  it("an amount mismatch is queued, and the customer sees only 'checking'", async () => {
    envExtra = {
      SLIP_VERIFY_PROVIDER: "easyslip",
      SLIP_VERIFY_API_KEY: "test-key-not-real",
    };
    providerAnswer = easySlipBody(200, "2026122503");
    const r = await upload("A", { qr: slipQr("2026122503") });
    expect(r).toMatchObject({ slipSent: "checking", slipPaid: false });
    expect(checks("A")[0].status).toBe("mismatch");
    const v = await view("A");
    expect(v.slip?.latest).toEqual(
      expect.objectContaining({ state: "checking", message: null }),
    );
    expect(JSON.stringify(v.slip)).not.toMatch(/amount|receiver|mismatch/);
    expect(orderStatus("A")).toBe("pending");
  });

  it("a rejected slip shows the shop's message, and another can be sent", async () => {
    await upload("A", { qr: slipQr("2026122504") });
    const [c] = checks("A");
    await rejectSlip(d1, {
      checkId: String(c.id),
      actorId: "staff-1",
      customerNote: "The amount is 50 baht short.",
    });
    const v = await view("A");
    expect(v.slip).toMatchObject({
      canUpload: true,
      latest: {
        state: "not_accepted",
        message: "The amount is 50 baht short.",
      },
    });
    const next = await upload("A", { qr: slipQr("2026122505") });
    expect(next.status).toBe(200);
    expect(checks("A")).toHaveLength(2);
  });

  it("the page echoes the access email so the upload form can prove access", async () => {
    expect((await view("A")).accessEmail).toBe("buyer@example.com");
  });
});

describe("rate limits", () => {
  it("per order: the 7th upload within an hour is refused", async () => {
    for (let i = 0; i < 6; i++) {
      const r = await upload("A", { ip: `198.51.100.${i}` });
      expect(r.status).toBe(200);
    }
    const r = await upload("A", { ip: "198.51.100.99" });
    expect(r).toMatchObject({ status: 429, slipError: "rate_limited" });
  });

  it("per IP: the 11th upload from one address is refused, even across orders", async () => {
    for (let i = 0; i < 10; i++) {
      await upload(i % 2 ? "A" : "B", { ip: "192.0.2.5", file: null });
    }
    const r = await upload("A", { ip: "192.0.2.5" });
    expect(r).toMatchObject({ status: 429, slipError: "rate_limited" });
    // Another address is not affected.
    expect((await upload("A", { ip: "192.0.2.6" })).status).toBe(200);
  });

  it("SHOP_RATE_LIMITS=off disables both", async () => {
    envExtra = { SHOP_RATE_LIMITS: "off" };
    for (let i = 0; i < 12; i++) {
      expect((await upload("A", { ip: "192.0.2.9" })).status).toBe(200);
    }
  });
});
