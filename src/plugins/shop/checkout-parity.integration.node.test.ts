/**
 * Money parity, end to end through the real handlers: the cart page, the
 * checkout page, the checkout summary (the Pay button), checkout/start,
 * the order row and the Admin API order payload must all say the same
 * amount, with stacked discounts, a free-gift line, a shipping discount,
 * cash on delivery and exclusive VAT.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { addCodes, upsertPromotion } from "$lib/server/admin-api/discounts";
import { getOrderRow, serializeOrders } from "$lib/server/admin-api/orders";
import { checkOrderDiscountInvariants } from "$lib/server/connectors/promotions-contract";
import type { CartSummary } from "$lib/shop/discount";
import { POST as startRoute } from "../../routes/api/shop/checkout/start/+server";
import { POST as summaryRoute } from "../../routes/api/shop/checkout/summary/+server";
import { load as checkoutLoad } from "../../routes/(www)/[locale]/checkout/+page.server";
import { load as cartLoad } from "../../routes/(www)/[locale]/cart/+page.server";

vi.mock("$app/environment", () => ({ dev: false }));

let sqlite: Database.Database;
let d1: D1Database;
const NOW = "2026-12-25T00:00:00.000Z";
const SESSION = "sess-parity-0000001";
const CART = "cart-parity-1";
const ALL = { product: true, order: true, shipping: true };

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

const loadEvent = (path: string) =>
  ({
    platform: { env: env() },
    cookies: jar({ khaopad_shop_cart: SESSION }),
    locals: { user: null, content: contentStub },
    params: { locale: "en" },
    url: new URL(`http://localhost${path}`),
    request: new Request(`http://localhost${path}`),
    depends: () => {},
  }) as never;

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
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected network call");
    }),
  );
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
     VALUES (?, ?, 'open', 'STACK10', ?, ?)`,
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

describe("one total from the cart to the Admin API", () => {
  it("stacked code + automatic + free gift + shipping discount + COD + exclusive VAT", async () => {
    await promo("p20", {
      type: "amount_off_products",
      method: "automatic",
      value: { kind: "percent", percent: 20 },
      targets: { scope: "variants", variant_skus: ["TEE-A"] },
      combines_with: ALL,
    });
    await promo("o10", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "percent", percent: 10 },
      combines_with: ALL,
      code_set: { kind: "shared", shared_code: "STACK10" },
    });
    await promo("gwp", {
      type: "gift_with_purchase",
      method: "automatic",
      conditions: { min_subtotal_satang: 100000 },
      rewards: {
        gift_variant_sku: "MINI-5ML",
        quantity: 1,
        auto_add: true,
        when_out_of_stock: "skip",
      },
      combines_with: ALL,
    });
    await promo("ship", {
      type: "free_shipping",
      method: "automatic",
      max_shipping_satang: 10000,
      destinations: { countries: ["TH"] },
      combines_with: ALL,
    });

    // Cart page: the gift line is added, and the estimate shows goods
    // after discounts.
    const cart = (await cartLoad(loadEvent("/en/cart"))) as {
      summary: CartSummary;
      items: Array<{ variantId: string; isGift: boolean }>;
    };
    expect(cart.items.filter((i) => i.isGift).map((i) => i.variantId)).toEqual([
      "v_gift",
    ]);
    // p20: 200.00 off TEE-A. o10: 10% of (800.00 + 900.00) = 170.00.
    // gift: 350.00 (its own line, 100% off). Goods: 2,250.00 − 720.00.
    expect(cart.summary.goodsDiscountSatang).toBe(72000);
    expect(cart.summary.codes).toEqual([
      expect.objectContaining({
        code: "STACK10",
        ok: true,
        amountSatang: 17000,
      }),
    ]);

    // Checkout page, then the Pay button with address, method and COD.
    const page = (await checkoutLoad(loadEvent("/en/checkout"))) as {
      summary: CartSummary;
    };
    expect(page.summary.goodsDiscountSatang).toBe(72000);
    const pay = await post(summaryRoute, "/api/shop/checkout/summary", {
      address: {
        countryCode: "TH",
        region: "Bangkok",
        postalCode: "10110",
        phone: ADDRESS.phone,
      },
      shippingMethod: "m1",
      paymentMethod: "cod",
      email: "buyer@example.com",
    });
    expect(pay.status).toBe(200);
    const s = pay.json.summary as CartSummary;
    // Shipping 60.00 fully covered; COD 30.00 is not.
    expect(s.shippingSatang).toBe(6000);
    expect(s.shippingDiscountSatang).toBe(6000);
    expect(s.codFeeSatang).toBe(3000);
    expect(s.discountSatang).toBe(78000);
    // VAT 7% of (2,250.00 + 90.00 − 780.00) = 109.20.
    expect(s.taxSatang).toBe(10920);
    // 2,250.00 + 90.00 + 109.20 − 780.00 = 1,669.20.
    expect(s.totalSatang).toBe(166920);

    // checkout/start charges exactly that.
    const res = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
      paymentMethod: "cod",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    const order = sqlite
      .prepare(
        `SELECT id, subtotal_satang, shipping_satang, cod_fee_satang, discount_satang,
                shipping_discount_satang, tax_satang, total_satang
         FROM shop_orders`,
      )
      .get() as Record<string, number | string>;
    expect(order).toMatchObject({
      subtotal_satang: s.subtotalSatang,
      shipping_satang: 9000,
      cod_fee_satang: 3000,
      discount_satang: s.discountSatang,
      shipping_discount_satang: s.shippingDiscountSatang,
      tax_satang: s.taxSatang,
      total_satang: s.totalSatang,
    });
    const lines = sqlite
      .prepare(
        `SELECT variant_id, is_gift, line_subtotal_satang, discount_allocated_satang
         FROM shop_order_items WHERE order_id = ? ORDER BY variant_id`,
      )
      .all(order.id) as Array<Record<string, number | string>>;
    expect(lines.find((l) => l.variant_id === "v_gift")).toMatchObject({
      is_gift: 1,
      line_subtotal_satang: 35000,
      discount_allocated_satang: 35000,
    });
    // Σ line allocations + shipping discount = the order discount.
    expect(
      lines.reduce((t, l) => t + Number(l.discount_allocated_satang), 0) +
        Number(order.shipping_discount_satang),
    ).toBe(order.discount_satang);
    // Four discounts reserved, one per row.
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM shop_discount_redemptions WHERE order_id = ?`,
        )
        .get(order.id),
    ).toEqual({ n: 4 });

    // The Admin API order payload says the same, and passes the contract
    // invariants Tonbab checks.
    const row = await getOrderRow(d1, String(order.id));
    const [api] = (await serializeOrders(d1, [row!], {
      includeCustomer: false,
    })) as Array<{
      amounts: Record<string, number>;
      discounts: Array<{ amount_satang: number }>;
    }>;
    expect(api.amounts).toMatchObject({
      total_satang: s.totalSatang,
      discount_satang: s.discountSatang,
      shipping_discount_satang: s.shippingDiscountSatang,
      tax_satang: s.taxSatang,
    });
    expect(api.discounts.reduce((t, d) => t + d.amount_satang, 0)).toBe(
      s.discountSatang,
    );
    expect(checkOrderDiscountInvariants(api as never)).toEqual({ ok: true });
  });

  it("a personal code used up on another channel is refused, not dropped", async () => {
    const oId = await promo("ny", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "fixed", fixed_satang: 20000 },
      combines_with: ALL,
      code_set: { kind: "unique", unique: { max_uses_per_code: 1 } },
    });
    await addCodes(d1, { id: "key_test" }, "ny", {
      codes: [{ code: "STACK10", external_ref: "cust-1" }],
    });
    const rc = sqlite
      .prepare(
        `SELECT id FROM shop_discount_redeem_codes WHERE code = 'STACK10'`,
      )
      .get() as { id: string };
    // Its one use went to an order elsewhere.
    exec(
      `INSERT INTO shop_discount_redemptions (discount_id, order_id, redeem_code_id, status, amount_satang, redeemed_at)
       VALUES (?, 'other-order', ?, 'redeemed', 20000, ?)`,
      oId,
      rc.id,
      NOW,
    );
    const res = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
    });
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      code: "DISCOUNT_INVALID",
      discountCode: "STACK10",
    });
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS n FROM shop_orders`).get(),
    ).toEqual({ n: 0 });
    expect(
      sqlite.prepare(`SELECT status FROM shop_carts WHERE id = ?`).get(CART),
    ).toEqual({ status: "open" });
  });
  it("three codes of one promotion: applied once, the order is written, nothing locked", async () => {
    const pId = await promo("p20u", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "percent", percent: 20 },
      combines_with: ALL,
      code_set: { kind: "unique", unique: { max_uses_per_code: 1 } },
    });
    await addCodes(d1, { id: "key_test" }, "p20u", {
      codes: [
        { code: "RC-A1", external_ref: "c-a" },
        { code: "RC-B1", external_ref: "c-b" },
        { code: "RC-C1", external_ref: "c-c" },
      ],
    });
    exec(
      `UPDATE shop_carts SET discount_code = 'RC-A1 RC-B1 RC-C1' WHERE id = ?`,
      CART,
    );
    const summary = await post(summaryRoute, "/api/shop/checkout/summary", {
      shippingMethod: "m1",
      address: ADDRESS,
    });
    const s = summary.json.summary as {
      discounts: { id: string; amountSatang: number }[];
      codes: { code: string; ok: boolean; reason?: string }[];
    };
    // 20% of 1,900.00 once.
    expect(s.discounts.filter((d) => d.id === pId)).toEqual([
      expect.objectContaining({ amountSatang: 38000 }),
    ]);
    expect(s.codes.map((c) => [c.code, c.ok, c.reason ?? null])).toEqual([
      ["RC-A1", true, null],
      ["RC-B1", false, "NOT_COMBINABLE"],
      ["RC-C1", false, "NOT_COMBINABLE"],
    ]);
    const res = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
      paymentMethod: "cod",
    });
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(
      sqlite
        .prepare(`SELECT discount_id, amount_satang FROM shop_order_discounts`)
        .all(),
    ).toEqual([{ discount_id: pId, amount_satang: 38000 }]);
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) AS n FROM shop_discount_redemptions`)
        .get(),
    ).toEqual({ n: 1 });
  });

  it("a failure after the order row is written undoes the order and reopens the cart", async () => {
    await promo("o10b", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "percent", percent: 10 },
      combines_with: ALL,
      code_set: { kind: "shared", shared_code: "STACK10" },
    });
    // Simulate a D1 write failing part-way (after shop_orders).
    sqlite.exec(`CREATE TRIGGER promo_fail BEFORE INSERT ON shop_order_discounts
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END`);
    const failed = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
      paymentMethod: "cod",
    });
    expect(failed.status).toBe(500);
    for (const t of [
      "shop_orders",
      "shop_order_items",
      "shop_order_discounts",
      "shop_discount_redemptions",
    ])
      expect(sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get(), t).toEqual(
        { n: 0 },
      );
    expect(
      sqlite.prepare(`SELECT status FROM shop_carts WHERE id = ?`).get(CART),
    ).toEqual({ status: "open" });
    // And the shopper can simply submit again.
    sqlite.exec(`DROP TRIGGER promo_fail`);
    const again = await post(startRoute, "/api/shop/checkout/start", {
      email: "buyer@example.com",
      shippingAddress: ADDRESS,
      shippingMethod: "m1",
      paymentMethod: "cod",
    });
    expect(again.status, JSON.stringify(again.json)).toBe(200);
  });
});
