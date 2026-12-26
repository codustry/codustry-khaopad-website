/**
 * The checkout total the customer sees must be the total the order gets.
 *
 *  - A code on the cart that no longer validates at checkout/start (a
 *    personal code bound to another email, accepted provisionally while
 *    the cart had no identity) is refused with 409 DISCOUNT_INVALID before
 *    anything is claimed, instead of placing the order at full price.
 *  - DISCOUNT_UNAVAILABLE (the last use went to another checkout) takes
 *    the code off the cart, so the resubmit it asks for goes through.
 *  - The checkout and cart pages show an automatic discount that beats
 *    the code, so their total matches what checkout/start charges.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type Database from "better-sqlite3";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { POST as startRoute } from "../../routes/api/shop/checkout/start/+server";
import { load as checkoutLoad } from "../../routes/(www)/[locale]/checkout/+page.server";
import { load as cartLoad } from "../../routes/(www)/[locale]/cart/+page.server";
import { addRedeemCodes, createDiscount } from "./discount-service";
import { DiscountUnavailableError, OrderService } from "./order-service";

vi.mock("$app/environment", () => ({ dev: false }));

let sqlite: Database.Database;
let d1: D1Database;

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
    // No shipping in these tests: the discount is the subject.
    SHOP_SHIPPING_ADDRESS_OPTIONAL: "true",
    CONTENT_CACHE: {
      get: async () => new Date().toISOString(),
      put: async () => {},
    },
  }) as unknown as App.Platform["env"];

const SESSION = "sess-discount-000001";
const CART = "cart-discount-1";

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => {
      throw new Error("unexpected network call");
    }),
  );
  const now = "2026-12-25T00:00:00.000Z";
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES ('prd-1', 'pen', 'active', ?, ?)`,
    )
    .run(now, now);
  // THB 1,150 a piece.
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES ('var-1', 'prd-1', 'PEN-1', 'active', 'Default', 115000)`,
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
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

function seedCart(qty: number, discountCode: string | null) {
  sqlite
    .prepare(
      `INSERT INTO shop_carts (id, session_id, status, discount_code, created_at, updated_at)
       VALUES (?, ?, 'open', ?, '2026-12-25T00:00:00Z', '2026-12-25T00:00:00Z')`,
    )
    .run(CART, SESSION, discountCode);
  sqlite
    .prepare(
      `INSERT INTO shop_cart_items (id, cart_id, variant_id, quantity, price_satang_at_add, added_at)
       VALUES ('item-1', ?, 'var-1', ?, 115000, '2026-12-25T00:00:00Z')`,
    )
    .run(CART, qty);
}

async function start(email: string) {
  const url = new URL("http://localhost/api/shop/checkout/start");
  const res = await startRoute({
    request: new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json", origin: url.origin },
      body: JSON.stringify({ email }),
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

const orders = () =>
  sqlite
    .prepare(
      `SELECT total_satang, discount_code_snapshot AS discount_code FROM shop_orders`,
    )
    .all() as Array<{ total_satang: number; discount_code: string | null }>;
const cartRow = () =>
  sqlite
    .prepare(`SELECT status, discount_code FROM shop_carts WHERE id = ?`)
    .get(CART) as { status: string; discount_code: string | null };
const reserved = () =>
  (
    sqlite
      .prepare(
        `SELECT reserved FROM shop_inventory_levels WHERE item_id = 'inv-1'`,
      )
      .get() as { reserved: number }
  ).reserved;

async function personalCode() {
  const promo = await createDiscount(d1, {
    codeSet: "unique",
    kind: "percent",
    valuePercent: 20,
  });
  await addRedeemCodes(d1, promo, [
    { code: "VIPAAA111", customerEmail: "buyer@example.com", maxUses: 1 },
  ]);
}

describe("checkout/start refuses a code it would otherwise drop", () => {
  it("a personal code bound to another email is refused, not silently dropped", async () => {
    await personalCode();
    seedCart(1, "VIPAAA111");
    const res = await start("someone-else@example.com");
    expect(res.status).toBe(409);
    expect(res.json).toMatchObject({
      ok: false,
      code: "DISCOUNT_INVALID",
      reason: "NOT_YOUR_CODE",
    });
    // Nothing claimed: no order, cart still open with its code, no hold.
    expect(orders()).toEqual([]);
    expect(cartRow()).toEqual({ status: "open", discount_code: "VIPAAA111" });
    expect(reserved()).toBe(0);
  });

  it("with the email the code was sent to, the order gets the discount", async () => {
    await personalCode();
    seedCart(1, "VIPAAA111");
    const res = await start("buyer@example.com");
    expect(res.status).toBe(200);
    expect(orders()).toEqual([
      { total_satang: 92000, discount_code: "VIPAAA111" },
    ]);
  });

  it("DISCOUNT_UNAVAILABLE takes the used-up code off the cart so the resubmit goes through", async () => {
    await personalCode();
    seedCart(1, "VIPAAA111");
    const spy = vi
      .spyOn(OrderService.prototype, "createFromCart")
      .mockRejectedValueOnce(new DiscountUnavailableError("x"));
    const first = await start("buyer@example.com");
    expect(first.status).toBe(409);
    expect(first.json.code).toBe("DISCOUNT_UNAVAILABLE");
    expect(cartRow()).toEqual({ status: "open", discount_code: null });
    spy.mockRestore();
    const again = await start("buyer@example.com");
    expect(again.status).toBe(200);
    expect(orders()).toEqual([{ total_satang: 115000, discount_code: null }]);
  });
});

describe("cart and checkout pages show the automatic discount start applies", () => {
  beforeEach(async () => {
    // 5% over THB 2,500.
    await createDiscount(d1, {
      method: "automatic",
      kind: "percent",
      valuePercent: 5,
      minOrderSatang: 250000,
    });
  });

  const loadEvent = () =>
    ({
      platform: { env: env() },
      cookies: jar({ khaopad_shop_cart: SESSION }),
      locals: { user: null, content: contentStub },
      params: { locale: "en" },
      url: new URL("http://localhost/en/checkout"),
      request: new Request("http://localhost/en/checkout"),
      depends: () => {},
    }) as never;

  it("the checkout total includes the automatic discount and matches the order", async () => {
    seedCart(3, null);
    type Page = {
      totalSatang?: number;
      summary: {
        totalSatang: number;
        discounts: Array<{ automatic: boolean; amountSatang: number }>;
      };
    };
    const page = (await checkoutLoad(loadEvent())) as Page;
    expect(page.summary.discounts).toMatchObject([
      { automatic: true, amountSatang: 17250 },
    ]);
    expect(page.totalSatang).toBe(327750);
    const cart = (await cartLoad(loadEvent())) as Page;
    expect(cart.summary.discounts).toMatchObject([
      { automatic: true, amountSatang: 17250 },
    ]);
    expect((await start("buyer@example.com")).status).toBe(200);
    expect(orders()[0].total_satang).toBe(page.totalSatang);
  });
});
