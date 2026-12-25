import type Database from "better-sqlite3";
import type { Cookies } from "@sveltejs/kit";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { CONSENT_COOKIE, emptyConsent, serializeConsent } from "$lib/consent";
import { ATTRIBUTION_COOKIE } from "$lib/server/analytics/attribution";
import { syncCartAttribution } from "$lib/server/shop/cart-attribution";
import { CartService } from "./cart-service";
import { OrderService } from "./order-service";
import { buildMarketingReport, marketingReportToCsv } from "./marketing-report";

/**
 * Attribution end to end on real SQLite: cookie → cart → order, the
 * consent rules on the way, and the marketing report over the result.
 */
const NOW = "2026-12-10T10:00:00.000Z";

let sqlite: Database.Database;
let d1: D1Database;

const touch = (over: Record<string, unknown> = {}) => ({
  channel: "paid_social",
  source: "facebook",
  medium: "paid_social",
  campaign: "xmas",
  content: "none",
  term: "none",
  referrer_host: "facebook.com",
  landing_path: "/th/products/a",
  click_id_type: "fbclid",
  click_id: "IwAR3",
  at: "2026-12-09",
  ...over,
});

function cookiesFor(
  consent: { analytics: boolean; marketing: boolean } | null,
  attr?: unknown,
) {
  const jar = new Map<string, string>();
  if (consent) {
    // cookies.get() returns the once-decoded value; the consent cookie
    // is stored URI-encoded, which parseConsent decodes.
    jar.set(
      CONSENT_COOKIE,
      serializeConsent({ ...emptyConsent(), ts: NOW, ...consent }),
    );
  }
  if (attr) jar.set(ATTRIBUTION_COOKIE, JSON.stringify(attr));
  return {
    get: (n: string) => jar.get(n),
    getAll: () => [],
    set: (n: string, v: string) => jar.set(n, v),
    delete: (n: string) => jar.delete(n),
    serialize: () => "",
  } as unknown as Cookies;
}

function seedVariant(id: string) {
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
    )
    .run(`p-${id}`, `p-${id}`, NOW, NOW);
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, status, title_cached, price_satang) VALUES (?, ?, 'active', 'Default', 25000)`,
    )
    .run(id, `p-${id}`);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, 1)`,
    )
    .run(`inv-${id}`, id);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?, 'default', 100, 0)`,
    )
    .run(`inv-${id}`);
}

async function orderWith(cookies: Cookies, discountCode: string | null = null) {
  const carts = new CartService(d1);
  const cart = await carts.ensureCart({ sessionId: `s-${Math.random()}` });
  await carts.addItem({ cartId: cart.id, variantId: "v1", quantity: 1 });
  await syncCartAttribution(d1, cart, cookies, { referringArticleId: "art_1" });
  const cartRow = sqlite
    .prepare(`SELECT attribution_json FROM shop_carts WHERE id = ?`)
    .get(cart.id) as {
    attribution_json: string | null;
  };
  await carts.startCheckout({ cartId: cart.id, email: "b@example.com" });
  const { orderId } = await new OrderService(d1).createFromCart({
    cartId: cart.id,
    email: "b@example.com",
    providerName: "beam",
    discountCodeSnapshot: discountCode,
  });
  const order = sqlite
    .prepare(`SELECT attribution_json FROM shop_orders WHERE id = ?`)
    .get(orderId) as {
    attribution_json: string | null;
  };
  return {
    orderId,
    cart: cartRow.attribution_json
      ? JSON.parse(cartRow.attribution_json)
      : null,
    order: order.attribution_json ? JSON.parse(order.attribution_json) : null,
  };
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  seedVariant("v1");
});

describe("cart and order attribution", () => {
  it("copies the cookie onto the cart and snapshots it on the order with the code used", async () => {
    const r = await orderWith(
      cookiesFor(
        { analytics: true, marketing: true },
        {
          first_touch: touch(),
          last_touch: touch({
            channel: "email",
            source: "newsletter",
            medium: "email",
            click_id_type: null,
            click_id: null,
            referrer_host: null,
          }),
        },
      ),
      "KOL-AMY",
    );
    expect(r.cart).toMatchObject({
      first_touch: { source: "facebook", click_id: "IwAR3" },
      referring_article_id: "art_1",
    });
    expect(r.order).toMatchObject({
      first_touch: { channel: "paid_social", click_id: "IwAR3" },
      last_touch: { channel: "email", source: "newsletter" },
      discount_code: "KOL-AMY",
      referring_article_id: "art_1",
    });
  });

  it("stores no click id value with analytics-only consent", async () => {
    const r = await orderWith(
      cookiesFor(
        { analytics: true, marketing: false },
        { first_touch: touch(), last_touch: touch() },
      ),
    );
    expect(r.order.first_touch).toMatchObject({
      click_id_type: "fbclid",
      click_id: null,
    });
  });

  it("stores nothing without analytics consent, even with a leftover cookie", async () => {
    const r = await orderWith(
      cookiesFor(
        { analytics: false, marketing: false },
        { first_touch: touch(), last_touch: touch() },
      ),
      "SAVE10",
    );
    expect(r.cart).toBeNull();
    expect(r.order).toBeNull();
    const none = await orderWith(
      cookiesFor(null, { first_touch: touch(), last_touch: touch() }),
    );
    expect(none.order).toBeNull();
  });

  it("clears the cart's attribution when consent is withdrawn before checkout", async () => {
    const carts = new CartService(d1);
    const cart = await carts.ensureCart({ sessionId: "s-w" });
    await syncCartAttribution(
      d1,
      cart,
      cookiesFor(
        { analytics: true, marketing: true },
        { first_touch: touch(), last_touch: touch() },
      ),
    );
    expect(cart.attributionJson).not.toBeNull();
    await syncCartAttribution(
      d1,
      cart,
      cookiesFor(
        { analytics: false, marketing: false },
        { first_touch: touch(), last_touch: touch() },
      ),
    );
    const row = sqlite
      .prepare(`SELECT attribution_json FROM shop_carts WHERE id = ?`)
      .get(cart.id) as { attribution_json: string | null };
    expect(row.attribution_json).toBeNull();
  });
});

describe("marketing report", () => {
  function paid(
    orderId: string,
    opts: {
      total: number;
      day: string;
      attribution?: unknown;
      code?: string | null;
      financial?: string;
      channel?: string;
      refund?: number;
    },
  ) {
    sqlite
      .prepare(
        `INSERT INTO shop_orders (id, order_number, email, status, financial_status, channel, subtotal_satang, total_satang,
           discount_code_snapshot, attribution_json, created_at, updated_at)
         VALUES (?, ?, 'b@example.com', 'paid', ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        orderId,
        `KHP-${orderId}`,
        opts.financial ?? "paid",
        opts.channel ?? "online_store",
        opts.total,
        opts.total,
        opts.code ?? null,
        opts.attribution ? JSON.stringify(opts.attribution) : null,
        `${opts.day}T05:00:00.000Z`,
        `${opts.day}T05:00:00.000Z`,
      );
    if (opts.refund) {
      sqlite
        .prepare(
          `INSERT INTO shop_order_adjustments (id, order_id, kind, amount_satang, created_at) VALUES (?, ?, 'refund_partial', ?, ?)`,
        )
        .run(
          `adj-${orderId}`,
          orderId,
          -opts.refund,
          `${opts.day}T06:00:00.000Z`,
        );
    }
  }

  beforeEach(() => {
    const fb = {
      first_touch: touch(),
      last_touch: touch({
        channel: "email",
        source: "newsletter",
        medium: "email",
        campaign: "reminder",
      }),
    };
    const google = {
      first_touch: touch({
        channel: "organic_search",
        source: "google",
        medium: "organic",
        campaign: "none",
      }),
      last_touch: touch({
        channel: "organic_search",
        source: "google",
        medium: "organic",
        campaign: "none",
      }),
    };
    paid("o1", {
      total: 100000,
      day: "2026-12-01",
      attribution: fb,
      code: "KOL-AMY",
      refund: 20000,
    });
    paid("o2", { total: 50000, day: "2026-12-02", attribution: google });
    paid("o3", { total: 30000, day: "2026-12-03", code: "KOL-AMY" });
    // Excluded: unpaid, other sales channel, outside the range.
    paid("o4", {
      total: 99999,
      day: "2026-12-03",
      attribution: fb,
      financial: "pending",
    });
    paid("o5", { total: 99999, day: "2026-12-03", channel: "tonbab_pos" });
    paid("o6", { total: 99999, day: "2026-11-30", attribution: fb });
  });

  const range = { from: "2026-12-01", to: "2026-12-31" };

  it("groups by last-touch channel with a not-tracked row", async () => {
    const r = await buildMarketingReport(d1, {
      ...range,
      by: "channel",
      model: "last",
    });
    expect(
      r.rows.map((x) => [
        x.key,
        x.orders,
        x.revenueSatang,
        x.netSatang,
        x.aovSatang,
      ]),
    ).toEqual([
      ["email", 1, 100000, 80000, 100000],
      ["organic_search", 1, 50000, 50000, 50000],
      [null, 1, 30000, 30000, 30000],
    ]);
    expect(r.totals).toEqual({
      orders: 3,
      revenueSatang: 180000,
      refundSatang: 20000,
      netSatang: 160000,
      aovSatang: 60000,
      attributedOrders: 2,
    });
  });

  it("switches to first touch", async () => {
    const r = await buildMarketingReport(d1, {
      ...range,
      by: "channel",
      model: "first",
    });
    expect(r.rows[0]).toMatchObject({
      key: "paid_social",
      revenueSatang: 100000,
    });
  });

  it("groups by source with medium, and by campaign", async () => {
    const bySource = await buildMarketingReport(d1, {
      ...range,
      by: "source",
      model: "last",
    });
    expect(bySource.rows[0]).toMatchObject({
      key: "newsletter",
      medium: "email",
    });
    const byCampaign = await buildMarketingReport(d1, {
      ...range,
      by: "campaign",
      model: "last",
    });
    expect(byCampaign.rows.map((x) => x.key)).toEqual([
      "reminder",
      "none",
      null,
    ]);
  });

  it("groups by discount code for every order, tracked or not", async () => {
    const r = await buildMarketingReport(d1, {
      ...range,
      by: "discount",
      model: "last",
    });
    expect(r.rows[0]).toMatchObject({
      key: "KOL-AMY",
      orders: 2,
      revenueSatang: 130000,
      aovSatang: 65000,
    });
    expect(r.rows[1]).toMatchObject({ key: null, orders: 1 });
  });

  it("exports CSV with a total row", async () => {
    const r = await buildMarketingReport(d1, {
      ...range,
      by: "source",
      model: "last",
    });
    const lines = marketingReportToCsv(r).split("\n");
    expect(lines[0]).toBe(
      "source,medium,orders,revenue_satang,refunds_satang,net_satang,aov_satang",
    );
    expect(lines).toContain("newsletter,email,1,100000,20000,80000,100000");
    expect(lines).toContain("(not tracked),,1,30000,0,30000,30000");
    expect(lines.at(-1)).toBe("TOTAL,,3,180000,20000,160000,60000");
  });

  it("guards CSV cells against spreadsheet formulas", async () => {
    paid("o7", {
      total: 1000,
      day: "2026-12-05",
      attribution: {
        first_touch: touch({ campaign: "-cmd" }),
        last_touch: touch({ campaign: "-cmd" }),
      },
    });
    const r = await buildMarketingReport(d1, {
      ...range,
      by: "campaign",
      model: "last",
    });
    expect(marketingReportToCsv(r)).toContain("\n'-cmd,");
  });
});
