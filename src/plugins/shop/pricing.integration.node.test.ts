/**
 * Cart pricing with the promotions engine, end to end on real SQLite
 * with the real migrations: stacked discounts, gift lines, personal
 * codes, v1 parity, and the order record (several discounts reserved,
 * per-line allocations, finalised at payment).
 *
 * Money parity: the totals priceCart returns are the totals the order is
 * written with (same function, same input), and the order row satisfies
 * the contract invariants (checkOrderDiscountInvariants's rules).
 */
import Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { upsertPromotion, addCodes } from "$lib/server/admin-api/discounts";
import { CartService } from "./cart-service";
import {
  chooseBestDiscount,
  createDiscount,
  evaluateAutomaticDiscounts,
  validateDiscount,
} from "./discount-service";
import { OrderService } from "./order-service";
import {
  cartCodes,
  orderDiscountsFrom,
  priceCart,
  withCartCode,
  withoutCartCode,
} from "./pricing";
import { computeTotals, type TaxConfig } from "./totals";
import { readFileSync } from "node:fs";
import { getOrderRow, serializeOrders } from "$lib/server/admin-api/orders";
import { checkOrderDiscountInvariants } from "$lib/server/connectors/promotions-contract";

const FIXTURES = new URL(
  "../../../contracts/connectors/fixtures/",
  import.meta.url,
).pathname;

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- wire JSON
type Json = Record<string, any>;

/** Every key of `expected` is in `actual`, recursively (first array item). */
function expectKeys(actual: Json, expected: Json, path = "$") {
  if (expected && typeof expected === "object" && !Array.isArray(expected)) {
    for (const k of Object.keys(expected)) {
      expect(Object.keys(actual ?? {}), `${path} missing ${k}`).toContain(k);
      if (expected[k] !== null && actual?.[k] != null)
        expectKeys(actual[k], expected[k], `${path}.${k}`);
    }
  } else if (Array.isArray(expected) && expected.length && actual?.length) {
    expectKeys(actual[0], expected[0], `${path}[0]`);
  }
}

async function adminOrder(orderId: string): Promise<Json> {
  const row = await getOrderRow(d1, orderId);
  const [wire] = await serializeOrders(d1, [row!], { includeCustomer: true });
  return wire as Json;
}

let sqlite: Database.Database;
let d1: D1Database;
const KEY = { id: "key_test" };
const TAX: TaxConfig = { enabled: true, ratePct: 7, pricesIncludeTax: true };
const SHIP = { satang: 5000, country: "TH", postcode: "10110" };
const NOW = "2026-12-25T10:00:00.000Z";

function seedVariant(id: string, sku: string, price: number, stock = 50) {
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES (?, ?, 'active', '2026-12-01', '2026-12-01')`,
    )
    .run(`prd_${id}`, `p-${id}`);
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants (id, product_id, sku, status, title_cached, price_satang)
       VALUES (?, ?, ?, 'active', ?, ?)`,
    )
    .run(id, `prd_${id}`, sku, sku, price);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, 1)`,
    )
    .run(`inv_${id}`, id);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?, 'default', ?, 0)`,
    )
    .run(`inv_${id}`, stock);
}

function seedCart(id: string, items: [string, number, number][]) {
  sqlite
    .prepare(
      `INSERT INTO shop_carts (id, session_id, status, created_at, updated_at)
       VALUES (?, ?, 'open', '2026-12-25', '2026-12-25')`,
    )
    .run(id, `sess_${id}`);
  items.forEach(([variant, qty, price], i) =>
    sqlite
      .prepare(
        `INSERT INTO shop_cart_items (id, cart_id, variant_id, quantity, price_satang_at_add, added_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(`ci_${id}_${i}`, id, variant, qty, price, `2026-12-25T00:00:0${i}Z`),
  );
}

const setCodes = (cartId: string, value: string | null) =>
  sqlite
    .prepare(`UPDATE shop_carts SET discount_code = ? WHERE id = ?`)
    .run(value, cartId);

const ALL = { product: true, order: true, shipping: true };

async function promo(externalId: string, body: Record<string, unknown>) {
  const r = await upsertPromotion(
    d1,
    KEY,
    externalId,
    { version: 1, status: "active", title: externalId, ...body },
    new Date(NOW),
  );
  return r.body.id as string;
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  seedVariant("v_a", "TEE-A", 100000);
  seedVariant("v_b", "MUG-B", 50000);
  seedVariant("v_gift", "MINI-5ML", 35000, 5);
});

describe("cart codes", () => {
  it("up to three codes, space separated, upper-cased; attribution is not a code", () => {
    let v = withCartCode(null, "ny-aaaa");
    v = withCartCode(v, "SAVE10");
    expect(cartCodes(v)).toEqual(["NY-AAAA", "SAVE10"]);
    v = withCartCode(v, "three");
    expect(withCartCode(v, "FOUR")).toBeNull();
    expect(cartCodes(withoutCartCode(v, "save10"))).toEqual([
      "NY-AAAA",
      "THREE",
    ]);
    expect(cartCodes("attribution:art_1")).toEqual([]);
  });
});

describe("stacking at checkout, and the order record", () => {
  it("product + order code + free shipping: one total everywhere; three uses reserved, then redeemed", async () => {
    const pId = await promo("p20", {
      type: "amount_off_products",
      method: "automatic",
      value: { kind: "percent", percent: 20 },
      targets: { scope: "variants", variant_skus: ["TEE-A"] },
      combines_with: ALL,
    });
    const oId = await promo("o10", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "percent", percent: 10 },
      combines_with: ALL,
      code_set: { kind: "shared", shared_code: "STACK10" },
    });
    const sId = await promo("ship", {
      type: "free_shipping",
      method: "automatic",
      max_shipping_satang: 10000,
      destinations: { countries: ["TH"] },
      combines_with: ALL,
    });
    seedCart("c1", [
      ["v_a", 1, 100000],
      ["v_b", 2, 50000],
    ]);
    setCodes("c1", "STACK10");
    const priced = await priceCart(d1, {
      cartId: "c1",
      customer: { email: "buyer@example.com" },
      shipping: SHIP,
      tax: TAX,
      now: NOW,
    });
    // p20: 20% of 1,000.00 = 200.00 on TEE-A.
    // o10: 10% of (800.00 + 1,000.00) = 180.00. ship: 50.00.
    expect(priced.discounts.map((d) => [d.discountId, d.amountSatang])).toEqual(
      [
        [pId, 20000],
        [oId, 18000],
        [sId, 5000],
      ],
    );
    expect(priced.codes).toEqual([
      expect.objectContaining({
        code: "STACK10",
        ok: true,
        amountSatang: 18000,
      }),
    ]);
    // 2,000.00 goods + 50.00 shipping − 430.00 = 1,620.00 (VAT inside).
    expect(priced.totals.totalSatang).toBe(162000);
    expect(priced.totals.discountSatang).toBe(43000);

    // checkout/start's sequence: lock, price the locked cart, write.
    await new CartService(d1).startCheckout({
      cartId: "c1",
      email: "buyer@example.com",
    });
    const atStart = await priceCart(d1, {
      cartId: "c1",
      customer: { email: "buyer@example.com" },
      shipping: SHIP,
      tax: TAX,
      now: NOW,
    });
    expect(atStart.totals).toEqual(priced.totals);
    const events: string[] = [];
    const orders = new OrderService(d1, { emitEvent: (e) => events.push(e) });
    const { orderId } = await orders.createFromCart({
      cartId: "c1",
      email: "buyer@example.com",
      providerName: "beam",
      shippingSatang: atStart.totals.shippingSatang,
      taxSatang: atStart.totals.taxSatang,
      taxIncludedSatang: atStart.totals.taxIncludedSatang,
      taxMode: "inclusive",
      discountSatang: atStart.totals.discountSatang,
      discounts: orderDiscountsFrom(atStart),
    });
    const order = sqlite
      .prepare(
        `SELECT subtotal_satang, shipping_satang, discount_satang, shipping_discount_satang,
                tax_satang, total_satang, discount_id, discount_code_snapshot
         FROM shop_orders WHERE id = ?`,
      )
      .get(orderId) as Record<string, number | string>;
    expect(order).toEqual({
      subtotal_satang: 200000,
      shipping_satang: 5000,
      discount_satang: 43000,
      shipping_discount_satang: 5000,
      tax_satang: 0,
      total_satang: atStart.totals.totalSatang,
      discount_id: oId, // the typed code is the primary discount
      discount_code_snapshot: "STACK10",
    });
    // Invariants 1–3 of the contract.
    const lines = sqlite
      .prepare(
        `SELECT id, discount_allocated_satang AS alloc FROM shop_order_items WHERE order_id = ?`,
      )
      .all(orderId) as { id: string; alloc: number }[];
    const od = sqlite
      .prepare(
        `SELECT id, discount_id, amount_satang, shipping_satang FROM shop_order_discounts
         WHERE order_id = ? ORDER BY position`,
      )
      .all(orderId) as {
      id: string;
      discount_id: string;
      amount_satang: number;
      shipping_satang: number;
    }[];
    expect(od.map((d) => d.discount_id)).toEqual([pId, oId, sId]);
    expect(od.reduce((s, d) => s + d.amount_satang, 0)).toBe(43000);
    for (const l of lines) {
      const sum = (
        sqlite
          .prepare(
            `SELECT COALESCE(SUM(amount_satang), 0) AS s FROM shop_order_item_discounts WHERE order_item_id = ?`,
          )
          .get(l.id) as { s: number }
      ).s;
      expect(sum).toBe(l.alloc);
    }
    expect(lines.reduce((s, l) => s + l.alloc, 0) + 5000).toBe(43000);

    const uses = () =>
      sqlite
        .prepare(
          `SELECT discount_id, status, amount_satang FROM shop_discount_redemptions WHERE order_id = ? ORDER BY discount_id`,
        )
        .all(orderId);
    expect(uses()).toHaveLength(3);
    expect(
      new Set((uses() as { status: string }[]).map((u) => u.status)),
    ).toEqual(new Set(["reserved"]));
    await orders.markPaid({ orderId, providerChargeId: "ch_1" });
    expect(
      new Set((uses() as { status: string }[]).map((u) => u.status)),
    ).toEqual(new Set(["redeemed"]));

    // The Admin API order: the contract's shape and invariants, and the
    // same money as the cart and checkout.
    const wire = await adminOrder(orderId);
    expect(checkOrderDiscountInvariants(wire)).toEqual({ ok: true });
    const fx = JSON.parse(
      readFileSync(FIXTURES + "orders.get.stacked-discounts-gwp.json", "utf8"),
    );
    expectKeys(wire, fx);
    expect(wire.amounts).toMatchObject({
      subtotal_satang: priced.totals.subtotalSatang,
      discount_satang: priced.totals.discountSatang,
      shipping_discount_satang: 5000,
      total_satang: priced.totals.totalSatang,
      tax_included_satang: priced.totals.taxIncludedSatang,
    });
    expect(
      wire.discounts.map((d: Json) => [d.type, d.code, d.amount_satang]),
    ).toEqual([
      ["amount_off_products", null, 20000],
      ["amount_off_order", "STACK10", 18000],
      ["free_shipping", null, 5000],
    ]);
    expect(wire.discount).toEqual({
      code: "STACK10",
      kind: "percentage",
      value: 10,
    });
  });

  it("a full code aborts the order and releases the uses already taken", async () => {
    await promo("p20", {
      type: "amount_off_products",
      method: "automatic",
      value: { kind: "percent", percent: 20 },
      targets: { scope: "all" },
      combines_with: ALL,
    });
    const oId = await promo("o10", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "percent", percent: 10 },
      combines_with: ALL,
      caps: { total_uses: 1 },
      code_set: { kind: "shared", shared_code: "ONCE10" },
    });
    seedCart("c2", [["v_a", 1, 100000]]);
    setCodes("c2", "ONCE10");
    await new CartService(d1).startCheckout({
      cartId: "c2",
      email: "b@example.com",
    });
    const priced = await priceCart(d1, {
      cartId: "c2",
      customer: { email: "b@example.com" },
      shipping: SHIP,
      tax: TAX,
      now: NOW,
    });
    // Someone else takes the last use between pricing and the order.
    sqlite
      .prepare(
        `INSERT INTO shop_discount_redemptions (discount_id, order_id, user_email, status, amount_satang, redeemed_at)
         VALUES (?, 'ord_other', 'x@example.com', 'reserved', 1, ?)`,
      )
      .run(oId, NOW);
    await expect(
      new OrderService(d1).createFromCart({
        cartId: "c2",
        email: "b@example.com",
        providerName: "beam",
        shippingSatang: priced.totals.shippingSatang,
        discountSatang: priced.totals.discountSatang,
        discounts: orderDiscountsFrom(priced),
      }),
    ).rejects.toMatchObject({
      name: "DiscountUnavailableError",
      discountId: oId,
    });
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS n FROM shop_discount_redemptions WHERE order_id != 'ord_other'`,
        )
        .get(),
    ).toEqual({ n: 0 });
  });
});

describe("gift with purchase", () => {
  async function gwp() {
    return promo("gwp", {
      type: "gift_with_purchase",
      method: "automatic",
      conditions: { min_subtotal_satang: 150000 },
      rewards: {
        gift_variant_sku: "MINI-5ML",
        quantity: 1,
        auto_add: true,
        when_out_of_stock: "skip",
      },
    });
  }
  const price = (cartId: string) =>
    priceCart(d1, {
      cartId,
      customer: { email: "g@example.com" },
      shipping: SHIP,
      tax: TAX,
      now: NOW,
    });
  const giftLines = (cartId: string) =>
    sqlite
      .prepare(
        `SELECT variant_id, quantity, price_satang_at_add, gift_discount_id FROM shop_cart_items WHERE cart_id = ? AND is_gift = 1`,
      )
      .all(cartId);

  it("a gift code priced read-only is good (gift pending) on an open cart; refused on a locked one", async () => {
    await promo("gwpcode", {
      type: "gift_with_purchase",
      method: "code",
      conditions: { min_subtotal_satang: 50000 },
      rewards: {
        gift_variant_sku: "MINI-5ML",
        quantity: 1,
        auto_add: true,
        when_out_of_stock: "skip",
      },
      code_set: { kind: "shared", shared_code: "GIFTME" },
    });
    seedCart("cg", [["v_a", 1, 100000]]);
    const preview = await priceCart(d1, {
      cartId: "cg",
      codes: ["GIFTME"],
      customer: {},
      shipping: null,
      tax: TAX,
      reconcileGifts: false,
    });
    expect(preview.codes).toEqual([
      expect.objectContaining({
        code: "GIFTME",
        ok: true,
        gift: true,
        amountSatang: 0,
      }),
    ]);
    // No gift line yet, so no money: the next cart load adds the line.
    expect(preview.totals.discountSatang).toBe(0);
    sqlite
      .prepare(`UPDATE shop_carts SET status = 'checkout' WHERE id = 'cg'`)
      .run();
    const locked = await priceCart(d1, {
      cartId: "cg",
      codes: ["GIFTME"],
      customer: {},
      shipping: null,
      tax: TAX,
    });
    expect(locked.codes).toEqual([
      { code: "GIFTME", ok: false, reason: "CONDITIONS_NOT_MET" },
    ]);
  });

  it("adds the gift at ฿0 net, removes it when the condition fails, never re-adds a declined one", async () => {
    const gId = await gwp();
    seedCart("c3", [["v_a", 2, 100000]]);
    const p1 = await price("c3");
    expect(giftLines("c3")).toEqual([
      {
        variant_id: "v_gift",
        quantity: 1,
        price_satang_at_add: 35000,
        gift_discount_id: gId,
      },
    ]);
    const gift = p1.lines.find((l) => l.isGift)!;
    expect(gift.discountSatang).toBe(35000);
    expect(p1.totals.subtotalSatang).toBe(235000);
    expect(p1.totals.totalSatang).toBe(200000 + 5000); // the gift nets to 0

    // Down to one item: under the minimum, the gift goes.
    sqlite
      .prepare(`UPDATE shop_cart_items SET quantity = 1 WHERE id = 'ci_c3_0'`)
      .run();
    const p2 = await price("c3");
    expect(giftLines("c3")).toEqual([]);
    expect(p2.totals.totalSatang).toBe(100000 + 5000);

    // Back up: it returns. The shopper removes it: declined for good.
    sqlite
      .prepare(`UPDATE shop_cart_items SET quantity = 2 WHERE id = 'ci_c3_0'`)
      .run();
    const p3 = await price("c3");
    const giftId = p3.lines.find((l) => l.isGift)!.id;
    const cart = new CartService(d1);
    await expect(
      cart.setQuantity({ cartId: "c3", cartItemId: giftId, quantity: 3 }),
    ).rejects.toMatchObject({ reason: "GIFT_LINE" });
    await cart.removeItem({ cartId: "c3", cartItemId: giftId });
    await price("c3");
    expect(giftLines("c3")).toEqual([]);
    // Buying the gift's variant is a normal line, never merged into a gift.
    await cart.addItem({ cartId: "c3", variantId: "v_gift", quantity: 1 });
    expect(giftLines("c3")).toEqual([]);
  });

  it("the gift line is written to the order with a 100% allocation and holds stock", async () => {
    await gwp();
    seedCart("c4", [["v_a", 2, 100000]]);
    await price("c4");
    await new CartService(d1).startCheckout({
      cartId: "c4",
      email: "g@example.com",
    });
    const priced = await price("c4");
    const { orderId } = await new OrderService(d1).createFromCart({
      cartId: "c4",
      email: "g@example.com",
      providerName: "beam",
      shippingSatang: priced.totals.shippingSatang,
      discountSatang: priced.totals.discountSatang,
      discounts: orderDiscountsFrom(priced),
    });
    expect(
      sqlite
        .prepare(
          `SELECT is_gift, line_subtotal_satang, discount_allocated_satang FROM shop_order_items
           WHERE order_id = ? AND variant_id = 'v_gift'`,
        )
        .get(orderId),
    ).toEqual({
      is_gift: 1,
      line_subtotal_satang: 35000,
      discount_allocated_satang: 35000,
    });
    const wire = await adminOrder(orderId);
    expect(checkOrderDiscountInvariants(wire)).toEqual({ ok: true });
    const giftLine = wire.lines.find((l: Json) => l.is_gift);
    expect(giftLine).toMatchObject({
      sku: "MINI-5ML",
      line_subtotal_satang: 35000,
      discount_allocated_satang: 35000,
      discount_allocations: [{ amount_satang: 35000 }],
    });
    expect(
      sqlite
        .prepare(
          `SELECT reserved FROM shop_inventory_levels WHERE item_id = 'inv_v_gift'`,
        )
        .get(),
    ).toEqual({ reserved: 1 });
  });

  it("a locked cart is never changed, and a gift it lacks isn't counted", async () => {
    await gwp();
    seedCart("c5", [["v_a", 2, 100000]]);
    await new CartService(d1).startCheckout({
      cartId: "c5",
      email: "g@example.com",
    });
    const p = await price("c5");
    expect(giftLines("c5")).toEqual([]);
    expect(p.discounts).toEqual([]);
    expect(p.totals.totalSatang).toBe(205000);
  });
});

describe("personal codes", () => {
  it("bound to an email: NOT_YOUR_CODE for someone else, applies for the owner", async () => {
    await promo("ny", {
      type: "amount_off_order",
      method: "code",
      value: { kind: "fixed", fixed_satang: 20000 },
      code_set: {
        kind: "unique",
        unique: {
          max_uses_per_code: 1,
          expiry: { mode: "relative", days_from_issue: 7 },
          bind: "email",
        },
      },
    });
    await addCodes(d1, KEY, "ny", {
      codes: [
        {
          code: "NY-7KQ2M9TA",
          external_ref: "c1",
          customer_email: "owner@example.com",
        },
      ],
    });
    seedCart("c6", [["v_a", 1, 100000]]);
    setCodes("c6", "ny-7kq2m9ta");
    const other = await priceCart(d1, {
      cartId: "c6",
      customer: { email: "someone@example.com" },
      shipping: null,
      tax: TAX,
    });
    expect(other.codes).toEqual([
      { code: "NY-7KQ2M9TA", ok: false, reason: "NOT_YOUR_CODE" },
    ]);
    const owner = await priceCart(d1, {
      cartId: "c6",
      customer: { email: "Owner@Example.com" },
      shipping: null,
      tax: TAX,
    });
    expect(owner.codes[0]).toMatchObject({ ok: true, amountSatang: 20000 });
  });
});

describe("Admin API order payload for orders written before the engine", () => {
  it("one synthesised discount; a free-shipping code's amount is the shipping part", async () => {
    const id = await createDiscount(d1, {
      code: "FREESHIP",
      kind: "free_shipping",
    });
    seedCart("c8", [["v_a", 1, 100000]]);
    await new CartService(d1).startCheckout({
      cartId: "c8",
      email: "l@example.com",
    });
    const { orderId } = await new OrderService(d1).createFromCart({
      cartId: "c8",
      email: "l@example.com",
      providerName: "beam",
      shippingSatang: 5000,
      discountSatang: 5000,
      discountIsFreeShipping: true,
      discountId: id,
      discountCodeSnapshot: "FREESHIP",
    });
    const wire = await adminOrder(orderId);
    expect(checkOrderDiscountInvariants(wire)).toEqual({ ok: true });
    expect(wire.discounts).toEqual([
      expect.objectContaining({
        id: `odl_${orderId}`,
        discount_id: id,
        code: "FREESHIP",
        type: "free_shipping",
        class: "shipping",
        amount_satang: 5000,
      }),
    ]);
    expect(wire.amounts.shipping_discount_satang).toBe(5000);
    expect(wire.lines[0]).toMatchObject({
      discount_allocations: [],
      is_gift: false,
    });
  });
});

describe("v1 parity", () => {
  it("a v1 code against a v1 automatic: the same winner and amount as the v1 path, same totals", async () => {
    await createDiscount(d1, {
      code: "SAVE10",
      kind: "percent",
      valuePercent: 10,
    });
    await createDiscount(d1, {
      method: "automatic",
      kind: "fixed_satang",
      valueSatang: 12000,
    });
    seedCart("c7", [
      ["v_a", 1, 100000],
      ["v_b", 1, 50000],
    ]);
    setCodes("c7", "SAVE10");
    const ctx = {
      subtotalSatang: 150000,
      shippingSatang: 5000,
      userEmail: "p@example.com",
    };
    const best = chooseBestDiscount(
      await validateDiscount(d1, { code: "SAVE10", ...ctx }),
      await evaluateAutomaticDiscounts(d1, ctx),
    )!;
    const priced = await priceCart(d1, {
      cartId: "c7",
      customer: { email: "p@example.com" },
      shipping: SHIP,
      tax: TAX,
    });
    expect(priced.discounts.map((d) => [d.discountId, d.amountSatang])).toEqual(
      [[best.discount.id, best.amountSatang]],
    );
    const v1 = computeTotals({
      lines: [
        { id: "ci_c7_0", amountSatang: 100000 },
        { id: "ci_c7_1", amountSatang: 50000 },
      ],
      shippingSatang: 5000,
      discountSatang: best.amountSatang,
      tax: TAX,
    });
    expect(priced.totals).toEqual(v1);
    // The automatic lost to the bigger code: BETTER_DISCOUNT_APPLIED is
    // only reported for codes, so the code shows as applied.
    expect(priced.codes[0]).toMatchObject({
      code: "SAVE10",
      ok: true,
      amountSatang: 15000,
    });
  });
});
