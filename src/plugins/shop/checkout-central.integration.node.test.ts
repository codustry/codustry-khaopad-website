/**
 * Promotions contract §7 end to end: a `redemption_scope: "global"` code
 * is reserved at Tonbab by checkout/start, committed when the order is
 * paid and released when it is cancelled (sync jobs), refused when
 * Tonbab says it is used, and refused (fail closed) when Tonbab is
 * unreachable or not configured. A code for this channel only keeps
 * working with Tonbab down.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { addCodes, upsertPromotion } from "$lib/server/admin-api/discounts";
import { POST as startRoute } from "../../routes/api/shop/checkout/start/+server";
import { TEST_WEBHOOK_SECRET } from "../../../contracts/connectors/gen-promotions";
import { connectorContext } from "$lib/server/connectors/service";
import { getConnector } from "$lib/server/connectors/service";
import { runCentralJob } from "$lib/server/connectors/tonbab-central";
import { OrderService } from "./order-service";

vi.mock("$app/environment", () => ({ dev: false }));

let sqlite: Database.Database;
let d1: D1Database;
const NOW = "2026-12-25T00:00:00.000Z";
const SESSION = "sess-parity-0000001";
const CART = "cart-parity-1";

const contentStub = {
  listWebhooksByEvent: async () => [],
  getWebhook: async () => ({ id: "wh_1", secret: TEST_WEBHOOK_SECRET }),
  getSettings: async () => ({ enabledPlugins: ["shop"] }),
  getArticleBySlug: async () => null,
} as unknown as import("$lib/server/content/types").ContentProvider;

const env = () =>
  ({
    DB: d1,
    BETTER_AUTH_SECRET: "test-secret-0123456789abcdef0123456789",
    SHOP_RATE_LIMITS: "off",
    TONBAB_PROMOTIONS_TOKEN: "tok_test_0123456789abcdef",
    CONTENT_CACHE: {
      get: async () => new Date().toISOString(),
      put: async () => {},
    },
  }) as unknown as App.Platform["env"];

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

function exec(sql: string, ...args: unknown[]) {
  sqlite.prepare(sql).run(...args);
}

function seedVariant(id: string, sku: string, price: number, stock = 20) {
  exec(
    `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
    `prd_${id}`,
    `p-${id.replace(/_/g, "-")}`,
    NOW,
    NOW,
  );
  exec(
    `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
     VALUES (?, ?, ?, 'active', ?, ?)`,
    id,
    `prd_${id}`,
    sku,
    sku,
    price,
  );
  exec(
    `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, 1)`,
    `inv_${id}`,
    id,
  );
  exec(
    `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?, 'default', ?, 0)`,
    `inv_${id}`,
    stock,
  );
}

async function promo(externalId: string, body: Record<string, unknown>) {
  const r = await upsertPromotion(
    d1,
    { id: "key_test" },
    externalId,
    { version: 1, status: "active", title: externalId, ...body },
    new Date(NOW),
  );
  return r.body.id as string;
}

const ADDRESS = {
  name: "Buyer",
  line1: "1 Sukhumvit Rd",
  city: "Bangkok",
  region: "Bangkok",
  postalCode: "10110",
  countryCode: "TH",
  phone: "0812345678",
};

async function post(
  route: (event: never) => Response | Promise<Response>,
  path: string,
  body: Record<string, unknown>,
) {
  const url = new URL(`http://localhost${path}`);
  const res = await route({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.origin },
      body: JSON.stringify(body),
    }),
    url,
    platform: { env: env() },
    cookies: jar({ khaopad_shop_cart: SESSION }),
    locals: { user: null, content: contentStub },
  } as never);
  return {
    status: res.status,
    json: (await res.json()) as Record<string, unknown>,
  };
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  seedVariant("v_a", "TEE-A", 100000);
  seedVariant("v_b", "MUG-B", 45000);
  seedVariant("v_gift", "MINI-5ML", 35000, 5);
  // Flat ฿60 to Thailand.
  exec(
    `INSERT INTO shop_shipping_zones (id, name, priority, country_codes, created_at, updated_at) VALUES ('z1', 'TH', 1, '["TH"]', ?, ?)`,
    NOW,
    NOW,
  );
  exec(
    `INSERT INTO shop_shipping_methods (id, zone_id, name, rate_type) VALUES ('m1', 'z1', 'Flat', 'flat')`,
  );
  exec(
    `INSERT INTO shop_shipping_rates (id, method_id, amount_satang) VALUES ('r1', 'm1', 6000)`,
  );
  // 7% VAT added on top; COD with a ฿30 fee.
  exec(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ('shop.tax', ?, ?)`,
    JSON.stringify({
      enabled: true,
      defaultRatePct: 7,
      pricesIncludeTax: false,
    }),
    NOW,
  );
  exec(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ('shop.payments.cod', ?, ?)`,
    JSON.stringify({
      enabled: true,
      feeSatang: 3000,
      maxOrderSatang: 0,
      allowedZones: [],
    }),
    NOW,
  );
  exec(
    `INSERT INTO shop_carts (id, session_id, status, discount_code, created_at, updated_at)
     VALUES (?, ?, 'open', NULL, ?, ?)`,
    CART,
    SESSION,
    NOW,
    NOW,
  );
  exec(
    `INSERT INTO shop_cart_items (id, cart_id, variant_id, quantity, price_satang_at_add, added_at)
     VALUES ('ci_a', ?, 'v_a', 1, 100000, ?), ('ci_b', ?, 'v_b', 2, 45000, ?)`,
    CART,
    NOW,
    CART,
    NOW,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

type Call = {
  url: string;
  body: Record<string, unknown>;
  headers: Record<string, string>;
};
let calls: Call[] = [];
/** Tonbab answers by path; `down` makes every call fail like a dead host. */
function tonbab(
  answers: {
    reserve?: [number, unknown];
    commit?: [number, unknown];
    down?: boolean;
  } = {},
) {
  calls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      if (!u.startsWith("https://tonbab.example/"))
        throw new Error(`unexpected fetch ${u}`);
      calls.push({
        url: u,
        body: JSON.parse(String(init?.body ?? "{}")),
        headers: init?.headers as Record<string, string>,
      });
      if (answers.down) throw new TypeError("fetch failed");
      const [status, json] = u.endsWith("/codes/reserve")
        ? (answers.reserve ?? [
            200,
            { reservation_id: "rsv_1", expires_at: null },
          ])
        : u.endsWith("/commit") && answers.commit
          ? answers.commit
          : [200, { status: "ok" }];
      return new Response(JSON.stringify(json), { status });
    }),
  );
}

function connectTonbab() {
  exec(
    `INSERT INTO connectors (id, kind, status, config, capabilities, secret_refs, webhook_id, created_at, updated_at)
     VALUES ('con_tonbab01', 'tonbab', 'active', ?, '[]', '["TONBAB_PROMOTIONS_TOKEN"]', 'wh_1', ?, ?)`,
    JSON.stringify({
      promotions_api: { base_url: "https://tonbab.example" },
      tonbab: { channel_store_id: "cs_khaopad_main" },
    }),
    NOW,
    NOW,
  );
}

async function personal(scope: "global" | "per_channel", code: string) {
  await promo(`ny-${scope}`, {
    type: "amount_off_order",
    method: "code",
    value: { kind: "fixed", fixed_satang: 20000 },
    redemption_scope: scope,
    code_set: { kind: "unique", unique: { max_uses_per_code: 1 } },
  });
  await addCodes(d1, { id: "key_test" }, `ny-${scope}`, {
    codes: [{ code, external_ref: `ref-${code}` }],
  });
  exec(`UPDATE shop_carts SET discount_code = ? WHERE id = ?`, code, CART);
}

const checkout = () =>
  post(startRoute, "/api/shop/checkout/start", {
    email: "buyer@example.com",
    shippingAddress: ADDRESS,
    shippingMethod: "m1",
  });
const count = (sql: string) => (sqlite.prepare(sql).get() as { n: number }).n;
const cartState = () =>
  sqlite
    .prepare(`SELECT status, discount_code FROM shop_carts WHERE id = ?`)
    .get(CART);
const jobs = () =>
  sqlite
    .prepare(
      `SELECT kind, payload, dedupe_key FROM sync_jobs ORDER BY created_at`,
    )
    .all() as Array<{ kind: string; payload: string; dedupe_key: string }>;
async function runJobs() {
  const connector = (await getConnector(d1, "con_tonbab01"))!;
  const ctx = connectorContext({ env: env(), content: contentStub }, connector);
  const out = [];
  for (const j of jobs())
    out.push(await runCentralJob(ctx, JSON.parse(j.payload)));
  return out;
}

describe("cross-channel codes (redemption_scope global)", () => {
  it("Tonbab up: reserved at checkout, committed when paid", async () => {
    connectTonbab();
    tonbab();
    await personal("global", "NY-GLOBAL1");
    const res = await checkout();
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(calls.map((c) => c.url)).toEqual([
      "https://tonbab.example/api/v1/promotions/codes/reserve",
    ]);
    const orderId = String(res.json.orderId);
    expect(calls[0].body).toMatchObject({
      code: "NY-GLOBAL1",
      channel_store_id: "cs_khaopad_main",
      order_ref: orderId,
      customer: { email: "buyer@example.com", phone: "+66812345678" },
      amount_satang: 20000,
      ttl_seconds: 172800,
    });
    // Per cart and code: a resubmit replays the same reservation.
    expect(calls[0].headers["idempotency-key"]).toBe(
      `khaopad:con_tonbab01:cart:${CART}:NY-GLOBAL1`,
    );
    expect(calls[0].headers["khaopad-signature"]).toMatch(
      /^t=\d+,v1=[0-9a-f]{64}$/,
    );
    expect(
      sqlite
        .prepare(
          `SELECT status, central_status, central_reservation_id, central_connector_id
           FROM shop_discount_redemptions WHERE order_id = ?`,
        )
        .get(orderId),
    ).toEqual({
      status: "reserved",
      central_status: "reserved",
      central_reservation_id: "rsv_1",
      central_connector_id: "con_tonbab01",
    });

    await new OrderService(d1).markPaid({ orderId, providerChargeId: "chg_1" });
    expect(jobs()).toEqual([
      expect.objectContaining({
        kind: "promotions.central",
        dedupe_key: `central:commit:${orderId}:${JSON.parse(jobs()[0].payload).discount_id}`,
      }),
    ]);
    const [result] = await runJobs();
    expect(result.summary).toMatchObject({
      action: "commit",
      result: "HTTP 200",
    });
    expect(calls.at(-1)!.url).toBe(
      "https://tonbab.example/api/v1/promotions/reservations/rsv_1/commit",
    );
    expect(calls.at(-1)!.headers["idempotency-key"]).toBe(
      `khaopad:con_tonbab01:${orderId}:NY-GLOBAL1:commit`,
    );
    expect(
      sqlite
        .prepare(
          `SELECT status, central_status FROM shop_discount_redemptions WHERE order_id = ?`,
        )
        .get(orderId),
    ).toEqual({ status: "redeemed", central_status: "committed" });
  });

  it("cancelled before payment: the central hold is released by a job", async () => {
    connectTonbab();
    tonbab();
    await personal("global", "NY-GLOBAL2");
    const res = await checkout();
    expect(res.status).toBe(200);
    const orderId = String(res.json.orderId);
    await new OrderService(d1).markCancelled({ orderId, cause: "expired" });
    expect(jobs().map((j) => JSON.parse(j.payload))).toEqual([
      expect.objectContaining({
        action: "release",
        order_id: orderId,
        code: "NY-GLOBAL2",
        reservation_id: "rsv_1",
        reason: "expired",
      }),
    ]);
    await runJobs();
    expect(calls.at(-1)).toMatchObject({
      url: "https://tonbab.example/api/v1/promotions/reservations/rsv_1/release",
      body: { order_ref: orderId, reason: "expired" },
    });
  });

  it("Tonbab says used: refused, taken off the cart and disabled here", async () => {
    connectTonbab();
    tonbab({ reserve: [409, { error: { code: "code_used" } }] });
    await personal("global", "NY-GLOBAL3");
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "DISCOUNT_INVALID",
      reason: "MAX_REDEMPTIONS_HIT",
      discountCode: "NY-GLOBAL3",
    });
    expect(count(`SELECT COUNT(*) AS n FROM shop_orders`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS n FROM shop_discount_redemptions`)).toBe(
      0,
    );
    expect(cartState()).toEqual({ status: "open", discount_code: null });
    expect(
      sqlite
        .prepare(
          `SELECT status, disabled_reason FROM shop_discount_redeem_codes WHERE code = 'NY-GLOBAL3'`,
        )
        .get(),
    ).toEqual({ status: "disabled", disabled_reason: "used_elsewhere" });
  });

  it("Tonbab down: fail closed with DISCOUNT_UNVERIFIABLE, nothing claimed, code kept", async () => {
    connectTonbab();
    tonbab({ down: true });
    await personal("global", "NY-GLOBAL4");
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "DISCOUNT_UNVERIFIABLE",
      discountCode: "NY-GLOBAL4",
    });
    expect(count(`SELECT COUNT(*) AS n FROM shop_orders`)).toBe(0);
    expect(count(`SELECT COUNT(*) AS n FROM shop_discount_redemptions`)).toBe(
      0,
    );
    // The request may have reached Tonbab: a delayed release by order_ref.
    expect(
      jobs().map((j) => [j.dedupe_key, JSON.parse(j.payload).action]),
    ).toEqual([[`central:release_ref:${CART}:NY-GLOBAL4`, "release_ref"]]);
    expect(cartState()).toEqual({
      status: "open",
      discount_code: "NY-GLOBAL4",
    });
    // Removing the code lets the order through at full price.
    exec(`UPDATE shop_carts SET discount_code = NULL WHERE id = ?`, CART);
    expect((await checkout()).status).toBe(200);
  });

  it("no Tonbab promotions API configured: a global code fails closed too", async () => {
    tonbab({ down: true });
    await personal("global", "NY-GLOBAL5");
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(res.json.code).toBe("DISCOUNT_UNVERIFIABLE");
    expect(calls).toEqual([]);
  });

  it("a code for this channel only keeps working while Tonbab is down", async () => {
    connectTonbab();
    tonbab({ down: true });
    await personal("per_channel", "NY-LOCAL1");
    const res = await checkout();
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(calls).toEqual([]);
    expect(
      sqlite.prepare(`SELECT discount_satang FROM shop_orders`).get(),
    ).toEqual({ discount_satang: 20000 });
  });

  it("COD: the hold lasts as long as the COD window (commit comes when the cash is in)", async () => {
    connectTonbab();
    tonbab();
    await personal("global", "NY-COD1");
    const res = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
      paymentMethod: "cod",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    // 45 days + 1 day.
    expect(calls[0].body.ttl_seconds).toBe(46 * 24 * 60 * 60);
  });

  it("a commit answered reservation_expired is a conflict: not committed, on the timeline", async () => {
    connectTonbab();
    tonbab({ commit: [409, { error: { code: "reservation_expired" } }] });
    await personal("global", "NY-LAPSE1");
    const res = await checkout();
    const orderId = String(res.json.orderId);
    await new OrderService(d1).markPaid({ orderId, providerChargeId: "chg_2" });
    const [result] = await runJobs();
    expect(result.summary).toMatchObject({
      action: "commit",
      result: "conflict",
    });
    expect(
      sqlite
        .prepare(
          `SELECT central_status FROM shop_discount_redemptions WHERE order_id = ?`,
        )
        .get(orderId),
    ).toEqual({ central_status: "conflict" });
    expect(
      sqlite
        .prepare(
          `SELECT kind, message FROM shop_order_events WHERE order_id = ? AND kind = 'sync'`,
        )
        .all(orderId),
    ).toEqual([
      {
        kind: "sync",
        message: expect.stringContaining("reservation_expired"),
      },
    ]);
  });

  it.each([401, 403, 404])(
    "Tonbab answers %i (our token/scope/URL): unverifiable, code kept and NOT disabled",
    async (status) => {
      connectTonbab();
      tonbab({ reserve: [status, { error: { code: "unauthorized" } }] });
      await personal("global", "NY-AUTH1");
      const res = await checkout();
      expect(res.status).toBe(409);
      expect(res.json.code).toBe("DISCOUNT_UNVERIFIABLE");
      expect(cartState()).toEqual({
        status: "open",
        discount_code: "NY-AUTH1",
      });
      expect(
        sqlite
          .prepare(
            `SELECT status FROM shop_discount_redeem_codes WHERE code = 'NY-AUTH1'`,
          )
          .get(),
      ).toEqual({ status: "active" });
      // Nothing can be held: no release job.
      expect(jobs()).toEqual([]);
    },
  );

  it("another refusal (422): off the cart, NOT disabled here", async () => {
    connectTonbab();
    tonbab({ reserve: [422, { error: { code: "not_your_code" } }] });
    await personal("global", "NY-REF1");
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "DISCOUNT_INVALID",
      reason: "NOT_ELIGIBLE",
    });
    expect(cartState()).toEqual({ status: "open", discount_code: null });
    expect(
      sqlite
        .prepare(
          `SELECT status FROM shop_discount_redeem_codes WHERE code = 'NY-REF1'`,
        )
        .get(),
    ).toEqual({ status: "active" });
  });

  it("code_reserved: 'try again shortly', off the cart, never disabled", async () => {
    connectTonbab();
    tonbab({ reserve: [409, { error: { code: "code_reserved" } }] });
    await personal("global", "NY-HELD1");
    const res = await checkout();
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "DISCOUNT_HELD",
      discountCode: "NY-HELD1",
    });
    expect(cartState()).toEqual({ status: "open", discount_code: null });
    expect(
      sqlite
        .prepare(
          `SELECT status FROM shop_discount_redeem_codes WHERE code = 'NY-HELD1'`,
        )
        .get(),
    ).toEqual({ status: "active" });
  });

  it("a timeout then a resubmit: same reserve key, the pending release is cancelled, the order goes through", async () => {
    connectTonbab();
    tonbab({ down: true });
    await personal("global", "NY-RETRY1");
    expect((await checkout()).json.code).toBe("DISCOUNT_UNVERIFIABLE");
    const firstKey = calls[0].headers["idempotency-key"];
    expect(jobs()).toHaveLength(1);
    tonbab();
    const res = await checkout();
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(calls[0].headers["idempotency-key"]).toBe(firstKey);
    expect(jobs()).toEqual([]);
    expect(
      sqlite
        .prepare(
          `SELECT status FROM shop_discount_redeem_codes WHERE code = 'NY-RETRY1'`,
        )
        .get(),
    ).toEqual({ status: "active" });
  });

  it("a release_ref job, when it runs, releases by order_ref", async () => {
    connectTonbab();
    tonbab({ down: true });
    await personal("global", "NY-REL1");
    await checkout();
    const payload = JSON.parse(jobs()[0].payload);
    tonbab();
    const [r] = await runJobs();
    expect(r.summary).toMatchObject({ action: "release_ref" });
    expect(calls.at(-1)).toMatchObject({
      url: "https://tonbab.example/api/v1/promotions/codes/release",
      body: { code: "NY-REL1", order_ref: payload.order_id, reason: "aborted" },
    });
    expect(calls.at(-1)!.headers["idempotency-key"]).toBe(
      `khaopad:con_tonbab01:cart:${CART}:NY-REL1:release`,
    );
  });
});
