/**
 * Cash on delivery (PR 7) end to end against real SQLite with every
 * migration, through the real routes and admin actions:
 *
 *  - checkout/start: the fee joins the delivery charge (VAT included),
 *    cod_fee_satang records it, the order is provider `cod` with a
 *    pending ledger attempt and stock held for the COD window; refused
 *    when off, outside the allowed zones, over the cap, or nothing ships;
 *  - /pay: a COD order cannot switch method, another order cannot
 *    switch to COD;
 *  - fulfilment (and delivery) before payment is allowed for COD only,
 *    in the admin action and the Admin API;
 *  - staff "Record payment" (method cod) and `POST /orders/{id}/payments`
 *    settle through markPaid: one ledger row (manual / cod / cod), the
 *    attempt cancelled, stock committed, legacy status follows the
 *    fulfilment axis;
 *  - the API is idempotent by source_ref (another Idempotency-Key, later,
 *    concurrently), refuses a reused ref with another amount, the wrong
 *    amount, a non-COD order and a paid order; needs payments:write,
 *    which no default grant carries; matches the contract fixtures;
 *  - the expiry sweep never cancels a COD order; a refused parcel is
 *    cancelled by staff and its held stock released.
 */
import Database from "better-sqlite3";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { POST as startRoute } from "../../routes/api/shop/checkout/start/+server";
import { POST as payRoute } from "../../routes/api/shop/checkout/pay/+server";
import { actions as orderActions } from "../../routes/(admin)/admin/shop/orders/[id]/+page.server";
import { POST as paymentsRoute } from "../../routes/api/v1/admin/orders/[id]/payments/+server";
import { POST as fulfilRoute } from "../../routes/api/v1/admin/orders/[id]/fulfillments/+server";
import { TONBAB_SCOPES } from "$lib/server/connectors/tonbab";
import {
  checkCodCollectedOrder,
  validatePaymentRecordRequest,
} from "$lib/server/connectors/payments-contract";
import { COD_HOLD_MS, COD_SETTINGS_KEY } from "./cod";
import { OrderService } from "./order-service";

vi.mock("$app/environment", () => ({ dev: false }));

const FIXTURES = new URL(
  "../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;
const fixture = (name: string) =>
  JSON.parse(readFileSync(FIXTURES + name, "utf8"));

let sqlite: Database.Database;
let d1: D1Database;
let n = 0;

const contentStub = {
  listWebhooksByEvent: async () => [],
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
  getArticleBySlug: async () => null,
} as unknown as import("$lib/server/content/types").ContentProvider;

const env = () =>
  ({
    DB: d1,
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    SHOP_RATE_LIMITS: "off",
    CONTENT_CACHE: {
      get: async () => new Date().toISOString(),
      put: async () => {},
    },
  }) as unknown as App.Platform["env"];

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ADDRESS = {
  name: "สมหญิง ใจดี",
  line1: "99/1 ถ.สุขุมวิท",
  city: "Khlong Toei",
  region: "Bangkok",
  postalCode: "10110",
  countryCode: "TH",
  phone: "+66812345678",
};

function setSetting(key: string, v: unknown) {
  sqlite
    .prepare(
      `INSERT OR REPLACE INTO site_settings (key, value, updated_at) VALUES (?, ?, '2026-12-25T00:00:00Z')`,
    )
    .run(key, JSON.stringify(v));
}

function codSettings(v: Record<string, unknown>) {
  setSetting(COD_SETTINGS_KEY, {
    enabled: true,
    feeSatang: 3000,
    maxOrderSatang: 0,
    allowedZones: [],
    ...v,
  });
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  n = 0;
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected network call");
    }),
  );
  const now = "2026-12-25T00:00:00.000Z";
  sqlite
    .prepare(
      `INSERT INTO users (id, name, email, email_verified, role, created_at, updated_at)
       VALUES ('admin-1', 'Admin', 'admin@example.com', 1, 'admin', ?, ?),
              ('editor-1', 'Editor', 'editor@example.com', 1, 'editor', ?, ?)`,
    )
    .run(now, now, now, now);
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES ('prd-1', 'sample-tee', 'active', ?, ?)`,
    )
    .run(now, now);
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES ('var-1', 'prd-1', 'TEE-1', 'active', 'Default', 25000)`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES ('inv-1', 'var-1', 1)`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved)
       VALUES ('inv-1', 'default', 10, 0)`,
    )
    .run();
  // Two zones: Thailand (5,000 satang) and the rest of the world.
  for (const [zone, codes, prio, method, amount] of [
    ["zone-th", '["TH"]', 10, "ship-th", 5000],
    ["zone-row", '["*"]', 100, "ship-row", 20000],
  ] as const) {
    sqlite
      .prepare(
        `INSERT INTO shop_shipping_zones (id, name, priority, country_codes, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(zone, zone, prio, codes, now, now);
    sqlite
      .prepare(
        `INSERT INTO shop_shipping_methods (id, zone_id, name, rate_type, active, position)
         VALUES (?, ?, ?, 'flat', 1, 1)`,
      )
      .run(method, zone, method);
    sqlite
      .prepare(
        `INSERT INTO shop_shipping_rates (id, method_id, amount_satang) VALUES (?, ?, ?)`,
      )
      .run(`rate-${method}`, method, amount);
  }
  // VAT 7% added on top, so the test proves the fee is taxed.
  setSetting("shop.tax", {
    enabled: true,
    defaultRatePct: 7,
    pricesIncludeTax: false,
    defaultTaxName: "VAT",
  });
  codSettings({});
});
afterEach(() => vi.unstubAllGlobals());

function jar(values: Record<string, string> = {}) {
  const store = new Map(Object.entries(values));
  return {
    get: (k: string) => store.get(k),
    getAll: () => [...store].map(([name, value]) => ({ name, value })),
    set: (k: string, v: string) => void store.set(k, v),
    delete: (k: string) => void store.delete(k),
    serialize: () => "",
  };
}

function seedCart(session: string, qty = 1) {
  const id = `cart-${session}`;
  sqlite
    .prepare(
      `INSERT INTO shop_carts (id, session_id, status, created_at, updated_at)
       VALUES (?, ?, 'open', '2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')`,
    )
    .run(id, session);
  sqlite
    .prepare(
      `INSERT INTO shop_cart_items (id, cart_id, variant_id, quantity, price_satang_at_add, added_at)
       VALUES (?, ?, 'var-1', ?, 25000, '2026-12-25T00:00:00Z')`,
    )
    .run(`item-${id}`, id, qty);
}

async function start(
  body: Record<string, unknown>,
  opts: { qty?: number } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  const session = `sess-cod-${String(++n).padStart(6, "0")}`;
  seedCart(session, opts.qty ?? 1);
  const url = new URL("http://localhost/api/shop/checkout/start");
  const res = await startRoute({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.origin },
      body: JSON.stringify({
        email: "buyer@example.com",
        shippingAddress: ADDRESS,
        shippingMethod: "ship-th",
        ...body,
      }),
    }),
    url,
    platform: { env: env() },
    cookies: jar({ khaopad_shop_cart: session }),
    locals: { user: null, content: contentStub },
  } as never);
  return { status: res.status, json: (await res.json()) as never };
}

async function pay(orderId: string, method?: string) {
  const url = new URL("http://localhost/api/shop/checkout/pay");
  const res = await payRoute({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.origin },
      body: JSON.stringify({ orderId, ...(method ? { method } : {}) }),
    }),
    url,
    platform: { env: env() },
    cookies: jar(),
    locals: { user: null, content: contentStub },
  } as never);
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

const order = (id: string) =>
  sqlite.prepare(`SELECT * FROM shop_orders WHERE id = ?`).get(id) as Record<
    string,
    unknown
  >;
const ledger = (id: string) =>
  sqlite
    .prepare(
      `SELECT * FROM shop_payment_transactions WHERE order_id = ? ORDER BY created_at`,
    )
    .all(id) as Array<Record<string, unknown>>;
const level = () =>
  sqlite
    .prepare(
      `SELECT on_hand, reserved FROM shop_inventory_levels WHERE item_id = 'inv-1'`,
    )
    .get() as { on_hand: number; reserved: number };
const holds = (id: string) =>
  sqlite
    .prepare(`SELECT * FROM shop_inventory_reservations WHERE order_id = ?`)
    .all(id) as Array<Record<string, unknown>>;

async function codOrder(): Promise<string> {
  const r = await start({ paymentMethod: "cod" });
  expect(r.status).toBe(200);
  return String(r.json.orderId);
}

/** Seed a pending order for another provider (direct PromptPay). */
function seedOtherOrder(id: string, provider = "promptpay_direct") {
  sqlite
    .prepare(
      `INSERT INTO shop_orders (id, order_number, email, status, financial_status, provider_name,
         subtotal_satang, total_satang, created_at, updated_at)
       VALUES (?, ?, 'buyer@example.com', 'pending', 'pending', ?, 25000, 25000,
         '2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')`,
    )
    .run(id, `KHP-${id}`, provider);
}

function adminEvent(
  id: string,
  fields: Record<string, string>,
  role = "admin",
) {
  const url = new URL(`http://localhost/admin/shop/orders/${id}`);
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.set(k, v);
  return {
    request: new Request(url, { method: "POST", body: fd }),
    url,
    params: { id },
    platform: { env: env() },
    locals: {
      user: { id: `${role}-1`, role, email: `${role}@example.com` },
      content: contentStub,
    },
  } as never;
}

function seedKey(scopes: string[]) {
  const raw = `kp_live_cod${++n}_${"x".repeat(30)}`;
  sqlite
    .prepare(
      `INSERT INTO api_keys (id, label, key_hash, prefix, scopes, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .run(
      `key${n}`,
      `Back office ${n}`,
      sha(raw),
      raw.slice(0, 12),
      JSON.stringify(scopes),
      new Date().toISOString(),
    );
  return raw;
}

async function api(
  handler: typeof paymentsRoute,
  key: string | null,
  id: string,
  body: unknown,
  idem = `idem-${++n}`,
) {
  const url = new URL(
    `https://shop.example.com/api/v1/admin/orders/${id}/payments`,
  );
  const headers = new Headers({
    "content-type": "application/json",
    "idempotency-key": idem,
  });
  if (key) headers.set("authorization", `Bearer ${key}`);
  const waits: Promise<unknown>[] = [];
  const res = await handler({
    request: new Request(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    }),
    url,
    params: { id },
    platform: {
      env: env(),
      ctx: {
        waitUntil: (p: Promise<unknown>) => waits.push(p.catch(() => {})),
      },
    },
    locals: { content: contentStub },
  } as never);
  await Promise.all(waits);
  const text = await res.text();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- checked by assertions
  return { status: res.status, body: (text ? JSON.parse(text) : null) as any };
}

const collect = (amount: number, ref = "tonbab:REM-1:line-1") => ({
  source_ref: ref,
  method: "cod",
  amount_satang: amount,
  currency: "THB",
  collected_at: "2026-12-26T09:30:00Z",
  note: "Courier remittance",
});

describe("checkout/start with cash on delivery", () => {
  it("adds the fee to the delivery charge (taxed), records it, holds stock for the COD window", async () => {
    const before = Date.now();
    const r = await start({ paymentMethod: "cod" });
    expect(r.status).toBe(200);
    expect(r.json.cod).toBe(true);
    const o = order(String(r.json.orderId));
    expect(o).toMatchObject({
      provider_name: "cod",
      financial_status: "pending",
      subtotal_satang: 25000,
      shipping_satang: 8000, // 5,000 shipping + 3,000 COD fee
      cod_fee_satang: 3000,
      tax_satang: 2310, // 7% of 33,000: the fee is taxed like shipping
      total_satang: 35310,
    });
    const [attempt] = ledger(String(o.id));
    expect(attempt).toMatchObject({
      kind: "charge",
      provider: "cod",
      method: "cod",
      status: "pending",
      provider_ref: `cod_${o.order_number}`,
    });
    const [hold] = holds(String(o.id));
    expect(Date.parse(String(hold.expires_at))).toBeGreaterThanOrEqual(
      before + COD_HOLD_MS - 60_000,
    );
    expect(level().reserved).toBe(1);
  });

  it("without COD the same cart pays no fee", async () => {
    const r = await start({});
    const o = order(String(r.json.orderId));
    expect(o).toMatchObject({
      provider_name: "beam",
      shipping_satang: 5000,
      cod_fee_satang: 0,
    });
    expect(r.json.cod).toBeUndefined();
  });

  it("is refused when off, outside the allowed zones, over the cap, or when nothing ships", async () => {
    codSettings({ enabled: false });
    expect((await start({ paymentMethod: "cod" })).json).toMatchObject({
      code: "COD_UNAVAILABLE",
      reason: "disabled",
    });
    codSettings({ allowedZones: ["zone-row"] });
    expect((await start({ paymentMethod: "cod" })).json).toMatchObject({
      reason: "zone",
    });
    codSettings({ allowedZones: ["zone-th"], maxOrderSatang: 35309 });
    expect((await start({ paymentMethod: "cod" })).json).toMatchObject({
      reason: "over_max",
    });
    codSettings({ maxOrderSatang: 35310 }); // the cap includes the fee: exactly at it is fine
    expect((await start({ paymentMethod: "cod" })).status).toBe(200);
    codSettings({});
    const noShip = await start({
      paymentMethod: "cod",
      shippingAddress: undefined,
      shippingMethod: undefined,
    });
    expect(noShip.status).toBe(400);
    // Refusals happen before the cart is claimed: no order, no hold.
    expect(
      (
        sqlite.prepare(`SELECT count(*) AS c FROM shop_orders`).get() as {
          c: number;
        }
      ).c,
    ).toBe(1);
  });
});

describe("/pay and COD", () => {
  it("a COD order cannot switch method; another order cannot switch to COD", async () => {
    const id = await codOrder();
    expect((await pay(id, "promptpay")).json).toMatchObject({
      code: "COD_ORDER",
    });
    expect((await pay(id, "card")).status).toBe(409);
    const again = await pay(id);
    expect(again.json).toMatchObject({
      ok: true,
      cod: { amountSatang: 35310 },
    });
    expect(ledger(id).filter((r) => r.status === "pending")).toHaveLength(1);

    const other = await start({});
    expect((await pay(String(other.json.orderId), "cod")).json).toMatchObject({
      code: "COD_NOT_SELECTED",
    });
    expect(order(String(other.json.orderId)).provider_name).toBe("beam");
  });
});

describe("fulfilment before payment", () => {
  it("is allowed for an unpaid COD order (ship, deliver) and refused for any other unpaid order", async () => {
    const id = await codOrder();
    await orderActions.fulfil(
      adminEvent(id, { carrier: "kerry", trackingNumber: "KEX1" }),
    );
    expect(order(id)).toMatchObject({
      fulfillment_status: "fulfilled",
      financial_status: "pending",
      status: "pending",
    });
    await orderActions.deliver(adminEvent(id, {}));
    expect(order(id).fulfillment_status).toBe("delivered");

    seedOtherOrder("ppd-1");
    const refused = (await orderActions.fulfil(adminEvent("ppd-1", {}))) as {
      status: number;
    };
    expect(refused.status).toBe(400);
    expect(order("ppd-1").fulfillment_status).toBe("unfulfilled");
    seedOtherOrder("beam-1", "beam");
    expect(await new OrderService(d1).markFulfilled("beam-1")).toBeNull();
  });

  it("the Admin API fulfils an unpaid COD order (201) and still refuses other unpaid orders (409)", async () => {
    const key = seedKey(["fulfillments:write"]);
    const id = await codOrder();
    const res = await api(fulfilRoute as never, key, id, {
      carrier: "kerry",
      tracking_number: "KEX2",
      line_ids: null,
      notify_customer: false,
    });
    expect(res.status).toBe(201);
    expect(res.body.fulfillment_status).toBe("fulfilled");
    expect(res.body.financial_status).toBe("pending");
    seedOtherOrder("ppd-2");
    const no = await api(fulfilRoute as never, key, "ppd-2", {
      line_ids: null,
      notify_customer: false,
    });
    expect(no.status).toBe(409);
  });
});

describe("staff record the collection", () => {
  it("pays the order through markPaid: one cod ledger row, attempt cancelled, stock committed", async () => {
    const id = await codOrder();
    await orderActions.fulfil(adminEvent(id, {}));
    const res = await orderActions.recordPayment(
      adminEvent(id, {
        method: "cod",
        amount: "353.10",
        reference: "KEX-REM-77",
        note: "",
        nonce: "nonce-cod-0001",
      }),
    );
    expect(res).toEqual({ paymentRecorded: true });
    // Paid, and the legacy status follows the fulfilment axis.
    expect(order(id)).toMatchObject({
      financial_status: "paid",
      status: "fulfilled",
      provider_name: "cod",
      payment_method: "cod",
    });
    const rows = ledger(id);
    expect(rows.filter((r) => r.status === "succeeded")).toEqual([
      expect.objectContaining({
        kind: "manual",
        provider: "cod",
        method: "cod",
        amount_satang: 35310,
        reference: "KEX-REM-77",
        created_by: "admin-1",
      }),
    ]);
    expect(rows.find((r) => r.kind === "charge")?.status).toBe("cancelled");
    expect(level()).toEqual({ on_hand: 9, reserved: 0 });
    // The same form again records nothing.
    await orderActions.recordPayment(
      adminEvent(id, {
        method: "cod",
        amount: "353.10",
        nonce: "nonce-cod-0001",
      }),
    );
    expect(ledger(id).filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("refuses the wrong amount, a non-COD order, and editors", async () => {
    const id = await codOrder();
    const wrong = (await orderActions.recordPayment(
      adminEvent(id, {
        method: "cod",
        amount: "350.00",
        nonce: "nonce-cod-0002",
      }),
    )) as { status: number };
    expect(wrong.status).toBe(400);
    seedOtherOrder("ppd-3");
    const notCod = (await orderActions.recordPayment(
      adminEvent("ppd-3", {
        method: "cod",
        amount: "250.00",
        nonce: "nonce-cod-0003",
      }),
    )) as { status: number };
    expect(notCod.status).toBe(400);
    const editor = (await orderActions.recordPayment(
      adminEvent(
        id,
        { method: "cod", amount: "353.10", nonce: "nonce-cod-0004" },
        "editor",
      ),
    )) as { status: number };
    expect(editor.status).toBe(403);
    expect(order(id).financial_status).toBe("pending");
    expect(order("ppd-3").financial_status).toBe("pending");
  });
});

describe("POST /api/v1/admin/orders/{id}/payments", () => {
  it("needs payments:write, which no default connector grant carries", async () => {
    expect(TONBAB_SCOPES).not.toContain("payments:write");
    const id = await codOrder();
    const none = await api(paymentsRoute, null, id, collect(35310));
    expect(none.status).toBe(401);
    const wrongScope = await api(
      paymentsRoute,
      seedKey([...TONBAB_SCOPES]),
      id,
      collect(35310),
    );
    expect(wrongScope.status).toBe(403);
    expect(wrongScope.body.error.details.required).toBe("payments:write");
    expect(order(id).financial_status).toBe("pending");
  });

  it("records the collection (201) and matches the contract fixtures", async () => {
    const key = seedKey(["payments:write", "orders:read"]);
    const id = await codOrder();
    const req = fixture("payments.post.request.json");
    expect(validatePaymentRecordRequest(req)).toEqual({ ok: true });
    const body = { ...req, amount_satang: 35310 };
    const res = await api(
      paymentsRoute,
      key,
      order(id).order_number as string,
      body,
    );
    expect(res.status).toBe(201);
    expect(checkCodCollectedOrder(res.body, body)).toEqual({ ok: true });
    expect(res.body.amounts.cod_fee_satang).toBe(3000);
    const fx = fixture("payments.post.response.json");
    expect(checkCodCollectedOrder(fx, req)).toEqual({ ok: true });
    for (const k of Object.keys(fx)) expect(Object.keys(res.body)).toContain(k);
    for (const k of Object.keys(fx.payments[0]))
      expect(Object.keys(res.body.payments[0])).toContain(k);
    for (const k of Object.keys(fx.amounts))
      expect(Object.keys(res.body.amounts)).toContain(k);
    // Customer data needs customers:read.
    expect(res.body.email).toBeNull();
    expect(ledger(id).find((r) => r.status === "succeeded")).toMatchObject({
      created_by: expect.stringMatching(/^api:Back office \d+$/),
      note: "collected 2026-12-26T09:30:00Z · Kerry COD remittance 2026-12-26",
    });
  });

  it("is idempotent by source_ref: another Idempotency-Key, later, records nothing (200)", async () => {
    const key = seedKey(["payments:write"]);
    const id = await codOrder();
    const first = await api(paymentsRoute, key, id, collect(35310), "idem-a");
    const again = await api(paymentsRoute, key, id, collect(35310), "idem-b");
    expect([first.status, again.status]).toEqual([201, 200]);
    expect(again.body.financial_status).toBe("paid");
    expect(ledger(id).filter((r) => r.status === "succeeded")).toHaveLength(1);
    // Same Idempotency-Key + same body: the stored response is replayed.
    const replay = await api(paymentsRoute, key, id, collect(35310), "idem-a");
    expect(replay.status).toBe(201);
  });

  it("two collections racing for one order: one payment, the other ref is refused", async () => {
    const key = seedKey(["payments:write"]);
    const id = await codOrder();
    const [a, b] = await Promise.all([
      api(paymentsRoute, key, id, collect(35310, "ref-a")),
      api(paymentsRoute, key, id, collect(35310, "ref-b")),
    ]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(ledger(id).filter((r) => r.status === "succeeded")).toHaveLength(1);
  });

  it("refuses a reused ref with another amount, the wrong amount, a non-COD order, a paid order", async () => {
    const key = seedKey(["payments:write"]);
    const id = await codOrder();
    const short = await api(paymentsRoute, key, id, collect(30000));
    expect(short.status).toBe(409);
    expect(short.body.error.details).toMatchObject({
      reason: "amount_mismatch",
      total_satang: 35310,
    });
    expect(order(id).financial_status).toBe("pending");

    await api(paymentsRoute, key, id, collect(35310, "ref-1"));
    const reused = await api(paymentsRoute, key, id, collect(35311, "ref-1"));
    expect(reused.body.error.details.reason).toBe("source_ref_reused");
    const paid = await api(paymentsRoute, key, id, collect(35310, "ref-2"));
    expect(paid.body.error.details.reason).toBe("not_pending");

    seedOtherOrder("ppd-4");
    const notCod = await api(paymentsRoute, key, "ppd-4", collect(25000));
    expect(notCod.body.error.details.reason).toBe("not_cod");
    expect(order("ppd-4").financial_status).toBe("pending");
    const missing = await api(paymentsRoute, key, "nope", collect(25000));
    expect(missing.status).toBe(404);
  });

  it("validates the body (400) and never accepts a slip: reference", async () => {
    const key = seedKey(["payments:write"]);
    const id = await codOrder();
    for (const bad of [
      { ...collect(35310), method: "card" },
      { ...collect(35310), amount_satang: 353.1 },
      { ...collect(35310), currency: "USD" },
      { ...collect(35310), source_ref: "has space" },
      { ...collect(35310), source_ref: "slip:014:REF" },
      { ...collect(35310), extra: true },
      { ...collect(35310), collected_at: "yesterday" },
    ]) {
      const r = await api(paymentsRoute, key, id, bad);
      expect(r.status, JSON.stringify(bad)).toBe(400);
    }
    expect(order(id).financial_status).toBe("pending");
  });
});

describe("expiry and refused parcels", () => {
  it("the expiry sweep never cancels a COD order", async () => {
    const id = await codOrder();
    seedOtherOrder("ppd-old");
    sqlite
      .prepare(`UPDATE shop_orders SET updated_at = '2026-01-01T00:00:00Z'`)
      .run();
    const n = await new OrderService(d1).expireStalePendingOrders(
      new Date("2026-12-25T00:00:00Z"),
    );
    expect(n).toBe(1);
    expect(order("ppd-old").financial_status).toBe("cancelled");
    expect(order(id).financial_status).toBe("pending");
  });

  it("staff cancel a refused parcel: held stock released; only for unpaid COD orders", async () => {
    const id = await codOrder();
    await orderActions.fulfil(adminEvent(id, {}));
    expect(level().reserved).toBe(1);
    const noReason = (await orderActions.cancelCod(
      adminEvent(id, { reason: "" }),
    )) as {
      status: number;
    };
    expect(noReason.status).toBe(400);
    expect(
      await orderActions.cancelCod(
        adminEvent(id, { reason: "Refused at door" }),
      ),
    ).toEqual({
      codCancelled: true,
    });
    expect(order(id).financial_status).toBe("cancelled");
    expect(level()).toEqual({ on_hand: 10, reserved: 0 });

    seedOtherOrder("ppd-5");
    const other = (await orderActions.cancelCod(
      adminEvent("ppd-5", { reason: "x" }),
    )) as { status: number };
    expect(other.status).toBe(409);
    const editor = (await orderActions.cancelCod(
      adminEvent(id, { reason: "x" }, "editor"),
    )) as { status: number };
    expect(editor.status).toBe(403);
  });
});
