import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { CartError, CartService, RESERVATION_TTL_MS } from "./cart-service";
import {
  DiscountUnavailableError,
  OrderService,
  PENDING_ORDER_EXPIRY_MS,
  pendingOrderExpiryMs,
} from "./order-service";
import { createDiscount, validateDiscount } from "./discount-service";

/**
 * Checkout correctness against REAL SQLite with the REAL migrations
 * (same harness as checkout-start.integration.node.test.ts):
 *
 *  - orders are charged at the CURRENT price, never a stale cart snapshot
 *  - one cart → one checkout → one order, even under concurrent requests
 *  - discount caps count unpaid orders, atomically, for every provider
 *  - an unpaid order cannot be paid after its stock went to someone else
 *  - withdrawn products cannot be bought; physical goods need shipping
 *  - payment flips only the order's own cart
 *  - carts are not reused across accounts; GETs never create carts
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

let sqlite: Database.Database;
let d1: D1Database;
let carts: CartService;
let orders: OrderService;

const NOW = new Date().toISOString();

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
  carts = new CartService(d1);
  orders = new OrderService(d1);
});

function seedVariant(
  id: string,
  opts: {
    priceSatang?: number;
    onHand?: number;
    productStatus?: string;
    requiresShipping?: boolean;
  } = {},
) {
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(`prod-${id}`, `prod-${id}`, opts.productStatus ?? "active", NOW, NOW);
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants
         (id, product_id, status, title_cached, price_satang, requires_shipping)
       VALUES (?, ?, 'active', 'Default', ?, ?)`,
    )
    .run(
      id,
      `prod-${id}`,
      opts.priceSatang ?? 10000,
      opts.requiresShipping === false ? 0 : 1,
    );
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_items (id, variant_id, tracked) VALUES (?, ?, 1)`,
    )
    .run(`inv-${id}`, id);
  sqlite
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved)
       VALUES (?, 'default', ?, 0)`,
    )
    .run(`inv-${id}`, opts.onHand ?? 10);
}

function level(variantId: string) {
  return sqlite
    .prepare(
      `SELECT on_hand AS onHand, reserved FROM shop_inventory_levels WHERE item_id = ?`,
    )
    .get(`inv-${variantId}`) as { onHand: number; reserved: number };
}

function setPrice(variantId: string, priceSatang: number) {
  sqlite
    .prepare(`UPDATE shop_product_variants SET price_satang = ? WHERE id = ?`)
    .run(priceSatang, variantId);
}

function cartStatus(cartId: string) {
  return (
    sqlite
      .prepare(`SELECT status FROM shop_carts WHERE id = ?`)
      .get(cartId) as {
      status: string;
    }
  ).status;
}

function orderRow(orderId: string) {
  return sqlite
    .prepare(
      `SELECT financial_status, total_satang, subtotal_satang, user_id, cart_id,
              discount_id, email
         FROM shop_orders WHERE id = ?`,
    )
    .get(orderId) as {
    financial_status: string;
    total_satang: number;
    subtotal_satang: number;
    user_id: string | null;
    cart_id: string | null;
    discount_id: string | null;
    email: string;
  };
}

function redemptions(discountId: string) {
  return sqlite
    .prepare(
      `SELECT order_id, status FROM shop_discount_redemptions WHERE discount_id = ?`,
    )
    .all(discountId) as Array<{ order_id: string; status: string }>;
}

/** A fresh open cart for `session` holding `qty` of `variantId`. */
async function cartWith(session: string, variantId: string, qty = 1) {
  const cart = await carts.ensureCart({ sessionId: session, userId: null });
  await carts.addItem({ cartId: cart.id, variantId, quantity: qty });
  return cart;
}

/** checkout/start's service sequence, minus HTTP. */
async function checkout(
  cartId: string,
  opts: {
    email?: string;
    discountId?: string | null;
    discountSatang?: number;
    userId?: string | null;
  } = {},
) {
  await carts.assertReadyForCheckout(cartId);
  const { reservations } = await carts.startCheckout({
    cartId,
    email: opts.email ?? "buyer@example.com",
  });
  const created = await orders.createFromCart({
    cartId,
    email: opts.email ?? "buyer@example.com",
    providerName: "beam",
    discountSatang: opts.discountSatang ?? 0,
    discountId: opts.discountId ?? null,
    userId: opts.userId ?? null,
  });
  await carts.linkHoldsToOrder(
    reservations.map((r) => r.cartItemId),
    created.orderId,
  );
  return created;
}

// ─── Current price at checkout ──────────────────────────────

describe("orders are charged at the current price", () => {
  it("refuses a stale snapshot with PRICE_CHANGED and refreshes the cart", async () => {
    seedVariant("v1", { priceSatang: 100, onHand: 100 }); // a typo price
    const cart = await cartWith("s1", "v1", 50);
    setPrice("v1", 250000); // the admin corrects it

    await expect(carts.assertReadyForCheckout(cart.id)).rejects.toMatchObject({
      reason: "PRICE_CHANGED",
    });
    // The second attempt prices from the refreshed snapshot.
    const { orderId } = await checkout(cart.id);
    expect(orderRow(orderId).subtotal_satang).toBe(250000 * 50);
    expect(orderRow(orderId).total_satang).toBe(250000 * 50);
  });

  it("createFromCart itself never writes an order at a stale price", async () => {
    seedVariant("v1", { priceSatang: 10000 });
    const cart = await cartWith("s1", "v1");
    await carts.startCheckout({ cartId: cart.id, email: "b@example.com" });
    setPrice("v1", 20000);
    await expect(
      orders.createFromCart({
        cartId: cart.id,
        email: "b@example.com",
        providerName: "beam",
      }),
    ).rejects.toMatchObject({ reason: "PRICE_CHANGED" });
    expect(
      sqlite.prepare(`SELECT count(*) AS n FROM shop_orders`).get(),
    ).toEqual({ n: 0 });
  });

  it("units added later take the current price, not the line's old snapshot", async () => {
    seedVariant("v1", { priceSatang: 10000 });
    const cart = await cartWith("s1", "v1");
    setPrice("v1", 15000);
    const line = await carts.addItem({
      cartId: cart.id,
      variantId: "v1",
      quantity: 1,
    });
    expect(line.priceSatangAtAdd).toBe(15000);
  });
});

// ─── One cart → one checkout → one order ────────────────────

describe("concurrent checkout of one cart", () => {
  it("exactly one of two racing startCheckout calls reserves stock", async () => {
    seedVariant("v1", { onHand: 10 });
    const cart = await cartWith("s1", "v1", 4);
    const results = await Promise.allSettled([
      carts.startCheckout({ cartId: cart.id, email: "b@example.com" }),
      carts.startCheckout({ cartId: cart.id, email: "b@example.com" }),
    ]);
    const won = results.filter((r) => r.status === "fulfilled");
    const lost = results.filter((r) => r.status === "rejected");
    expect(won).toHaveLength(1);
    expect(lost).toHaveLength(1);
    expect((lost[0] as PromiseRejectedResult).reason).toBeInstanceOf(CartError);
    expect(
      ((lost[0] as PromiseRejectedResult).reason as CartError).reason,
    ).toBe("CART_LOCKED");
    expect(level("v1").reserved).toBe(4);
    expect(
      sqlite
        .prepare(`SELECT count(*) AS n FROM shop_inventory_reservations`)
        .get(),
    ).toEqual({ n: 1 });
  });

  it("a cart can never become two orders", async () => {
    seedVariant("v1");
    const cart = await cartWith("s1", "v1");
    await carts.startCheckout({ cartId: cart.id, email: "b@example.com" });
    const input = {
      cartId: cart.id,
      email: "b@example.com",
      providerName: "beam",
    };
    await orders.createFromCart(input);
    await expect(orders.createFromCart(input)).rejects.toMatchObject({
      reason: "CART_LOCKED",
    });
    expect(
      sqlite.prepare(`SELECT count(*) AS n FROM shop_orders`).get(),
    ).toEqual({ n: 1 });
  });

  it("a failed reservation drops the claim, so the next attempt can proceed", async () => {
    seedVariant("v1", { onHand: 1 });
    const cart = await cartWith("s1", "v1");
    sqlite.prepare(`UPDATE shop_inventory_levels SET reserved = 1`).run();
    await expect(
      carts.startCheckout({ cartId: cart.id, email: "b@example.com" }),
    ).rejects.toMatchObject({ reason: "OUT_OF_STOCK" });
    sqlite.prepare(`UPDATE shop_inventory_levels SET reserved = 0`).run();
    await carts.startCheckout({ cartId: cart.id, email: "b@example.com" });
    expect(cartStatus(cart.id)).toBe("checkout_started");
  });

  it("abortCheckout gives the stock back and reopens the cart", async () => {
    seedVariant("v1", { onHand: 5 });
    const cart = await cartWith("s1", "v1", 2);
    await carts.startCheckout({ cartId: cart.id, email: "b@example.com" });
    expect(level("v1").reserved).toBe(2);
    await carts.abortCheckout(cart.id);
    expect(level("v1").reserved).toBe(0);
    expect(cartStatus(cart.id)).toBe("open");
    // And the reopened cart checks out normally.
    await checkout(cart.id);
    expect(level("v1").reserved).toBe(2);
  });
});

// ─── Discount caps ──────────────────────────────────────────

describe("discount caps count unpaid orders, atomically", () => {
  async function singleUse(extra: { maxPerCustomer?: number } = {}) {
    return createDiscount(d1, {
      code: "ONCE",
      kind: "fixed_satang",
      valueSatang: 1000,
      maxRedemptions: extra.maxPerCustomer ? null : 1,
      maxPerCustomer: extra.maxPerCustomer ?? null,
    });
  }

  it("a second pending order cannot claim a maxRedemptions=1 code", async () => {
    seedVariant("v1");
    const id = await singleUse();
    const a = await cartWith("sa", "v1");
    const b = await cartWith("sb", "v1");
    await checkout(a.id, {
      email: "a@x.com",
      discountId: id,
      discountSatang: 1000,
    });
    // Unpaid, but the use is taken: validation already says so…
    const outcome = await validateDiscount(d1, {
      code: "ONCE",
      subtotalSatang: 10000,
      shippingSatang: 0,
      userEmail: "b@x.com",
    });
    expect(outcome).toMatchObject({ ok: false, reason: "MAX_REDEMPTIONS_HIT" });
    // …and the order write refuses it even when validation was skipped.
    await expect(
      checkout(b.id, {
        email: "b@x.com",
        discountId: id,
        discountSatang: 1000,
      }),
    ).rejects.toBeInstanceOf(DiscountUnavailableError);
    expect(redemptions(id)).toEqual([
      { order_id: expect.any(String), status: "reserved" },
    ]);
  });

  it("racing orders for the last use: exactly one gets it", async () => {
    const id = await singleUse();
    const outcomes = await Promise.allSettled(
      ["o1", "o2", "o3"].map(async (orderId) => {
        const { reserveRedemption } = await import("./discount-service");
        return reserveRedemption(d1, {
          discountId: id,
          orderId,
          userEmail: `${orderId}@x.com`,
          amountSatang: 1000,
        });
      }),
    );
    const claimed = outcomes.filter(
      (o) => o.status === "fulfilled" && o.value === true,
    );
    expect(claimed).toHaveLength(1);
    expect(redemptions(id)).toHaveLength(1);
  });

  it("maxPerCustomer counts the same email's unpaid orders", async () => {
    seedVariant("v1");
    const id = await singleUse({ maxPerCustomer: 1 });
    const a = await cartWith("sa", "v1");
    const b = await cartWith("sb", "v1");
    await checkout(a.id, {
      email: "same@x.com",
      discountId: id,
      discountSatang: 1000,
    });
    await expect(
      checkout(b.id, {
        email: "same@x.com",
        discountId: id,
        discountSatang: 1000,
      }),
    ).rejects.toBeInstanceOf(DiscountUnavailableError);
  });

  it("payment finalises the use (any provider); cancelling an unpaid order releases it", async () => {
    seedVariant("v1");
    const id = await singleUse();
    const a = await cartWith("sa", "v1");
    const { orderId } = await checkout(a.id, {
      email: "a@x.com",
      discountId: id,
      discountSatang: 1000,
    });
    expect(orderRow(orderId).discount_id).toBe(id);

    await orders.markCancelled({ orderId });
    expect(redemptions(id)).toEqual([]);

    // Freed: the next customer can use it, and paying records it as used.
    const b = await cartWith("sb", "v1");
    const second = await checkout(b.id, {
      email: "b@x.com",
      discountId: id,
      discountSatang: 1000,
    });
    await orders.markPaid({
      orderId: second.orderId,
      providerChargeId: "pi_1",
    });
    expect(redemptions(id)).toEqual([
      { order_id: second.orderId, status: "redeemed" },
    ]);
  });
});

// ─── Lapsed holds, late payment, pending expiry ─────────────

describe("an unpaid order cannot be paid for stock sold to someone else", () => {
  const later = (ms: number) => new Date(Date.now() + ms);

  it("re-taking a lapsed hold fails once the last unit has been sold", async () => {
    seedVariant("v1", { onHand: 1 });
    const a = await cartWith("sa", "v1");
    const { orderId: orderA } = await checkout(a.id);
    // A's hold lapses; B buys and pays for the last unit.
    await carts.sweepExpiredReservations(later(RESERVATION_TTL_MS + 60_000));
    const b = await cartWith("sb", "v1");
    const { orderId: orderB } = await checkout(b.id);
    await orders.markPaid({ orderId: orderB, providerChargeId: "ch_b" });
    expect(level("v1")).toEqual({ onHand: 0, reserved: 0 });

    // A comes back to pay: refused.
    expect(await carts.reacquireOrderHolds(orderA)).toMatchObject({
      ok: false,
      reason: "OUT_OF_STOCK",
    });
  });

  it("re-takes a lapsed hold when stock allows, and payment moves stock once", async () => {
    seedVariant("v1", { onHand: 3 });
    const a = await cartWith("sa", "v1");
    const { orderId } = await checkout(a.id);
    await carts.sweepExpiredReservations(later(RESERVATION_TTL_MS + 60_000));
    expect(level("v1")).toEqual({ onHand: 3, reserved: 0 });

    expect(await carts.reacquireOrderHolds(orderId)).toEqual({
      ok: true,
      reacquired: 1,
    });
    // A second /pay call does not reserve again.
    expect(await carts.reacquireOrderHolds(orderId)).toEqual({
      ok: true,
      reacquired: 0,
    });
    expect(level("v1")).toEqual({ onHand: 3, reserved: 1 });

    await orders.markPaid({ orderId, providerChargeId: "ch_a" });
    // One unit sold — the lapsed ledger row does not deduct a second.
    expect(level("v1")).toEqual({ onHand: 2, reserved: 0 });
  });

  it("a payment landing after the hold lapsed and the unit sold is flagged, not silent", async () => {
    seedVariant("v1", { onHand: 1 });
    const a = await cartWith("sa", "v1");
    const { orderId: orderA } = await checkout(a.id);
    await carts.sweepExpiredReservations(later(RESERVATION_TTL_MS + 60_000));
    const b = await cartWith("sb", "v1");
    const { orderId: orderB } = await checkout(b.id);
    await orders.markPaid({ orderId: orderB, providerChargeId: "ch_b" });

    // A's still-open QR gets paid anyway (no /pay call in between).
    await orders.markPaid({ orderId: orderA, providerChargeId: "ch_a" });
    const notes = sqlite
      .prepare(
        `SELECT message FROM shop_order_events WHERE order_id = ? AND kind = 'note'`,
      )
      .all(orderA) as Array<{ message: string }>;
    expect(notes.some((n) => /Stock shortfall/.test(n.message))).toBe(true);
  });

  it("expires stale unpaid orders: live holds and discount uses come back", async () => {
    seedVariant("v1", { onHand: 5 });
    const id = await createDiscount(d1, {
      code: "ONCE",
      kind: "fixed_satang",
      valueSatang: 1000,
      maxRedemptions: 1,
    });
    const a = await cartWith("sa", "v1", 2);
    const { orderId } = await checkout(a.id, {
      discountId: id,
      discountSatang: 1000,
    });
    // Keep the hold live (as a minted charge would), then age the order.
    await carts.extendOrderHolds(orderId, later(PENDING_ORDER_EXPIRY_MS * 2));
    expect(level("v1").reserved).toBe(2);

    // Inside the window: untouched.
    expect(await orders.expireStalePendingOrders(later(60 * 60 * 1000))).toBe(
      0,
    );
    // Past it: cancelled, hold released exactly once, code freed.
    const past = later(PENDING_ORDER_EXPIRY_MS + 60_000);
    expect(await orders.expireStalePendingOrders(past)).toBe(1);
    expect(orderRow(orderId).financial_status).toBe("cancelled");
    expect(level("v1")).toEqual({ onHand: 5, reserved: 0 });
    expect(redemptions(id)).toEqual([]);
    // Idempotent, and never touches paid orders.
    expect(await orders.expireStalePendingOrders(past)).toBe(0);
  });

  it("cancelling an order whose hold already lapsed does not release it twice", async () => {
    seedVariant("v1", { onHand: 5 });
    const a = await cartWith("sa", "v1", 2);
    const { orderId } = await checkout(a.id);
    await carts.sweepExpiredReservations(later(RESERVATION_TTL_MS + 60_000));
    // Another shopper now holds 2.
    const b = await cartWith("sb", "v1", 2);
    await carts.startCheckout({ cartId: b.id, email: "b@x.com" });
    expect(level("v1").reserved).toBe(2);

    await orders.markCancelled({ orderId });
    expect(level("v1").reserved).toBe(2); // B's hold survives
  });

  it("the expiry window is configurable; 0 disables it", () => {
    expect(pendingOrderExpiryMs(undefined)).toBe(PENDING_ORDER_EXPIRY_MS);
    expect(pendingOrderExpiryMs("72")).toBe(72 * 60 * 60 * 1000);
    expect(pendingOrderExpiryMs("0")).toBe(0);
    expect(pendingOrderExpiryMs("soon")).toBe(PENDING_ORDER_EXPIRY_MS);
    expect(pendingOrderExpiryMs("-1")).toBe(PENDING_ORDER_EXPIRY_MS);
  });
});

// ─── Withdrawn products, shipping ───────────────────────────

describe("only products that are for sale can be bought", () => {
  it("refuses to add a variant of an archived or draft product", async () => {
    seedVariant("arch", { productStatus: "archived" });
    seedVariant("draft", { productStatus: "draft" });
    const cart = await carts.ensureCart({ sessionId: "s1", userId: null });
    for (const variantId of ["arch", "draft"]) {
      await expect(
        carts.addItem({ cartId: cart.id, variantId, quantity: 1 }),
      ).rejects.toMatchObject({ reason: "VARIANT_UNAVAILABLE" });
    }
  });

  it("refuses checkout when a carted product was archived meanwhile", async () => {
    seedVariant("v1");
    const cart = await cartWith("s1", "v1");
    sqlite
      .prepare(
        `UPDATE shop_products SET status = 'archived' WHERE id = 'prod-v1'`,
      )
      .run();
    await expect(carts.assertReadyForCheckout(cart.id)).rejects.toMatchObject({
      reason: "VARIANT_UNAVAILABLE",
    });
    await expect(
      carts.startCheckout({ cartId: cart.id, email: "b@x.com" }),
    ).rejects.toMatchObject({ reason: "VARIANT_UNAVAILABLE" });
    expect(level("v1").reserved).toBe(0);
  });

  it("reports whether a cart holds goods that ship", async () => {
    seedVariant("ebook", { requiresShipping: false });
    seedVariant("bottle");
    const digital = await cartWith("s1", "ebook");
    expect((await carts.getCartShippingContext(digital.id)).needsShipping).toBe(
      false,
    );
    await carts.addItem({
      cartId: digital.id,
      variantId: "bottle",
      quantity: 1,
    });
    expect((await carts.getCartShippingContext(digital.id)).needsShipping).toBe(
      true,
    );
  });
});

// ─── Cart ownership, cart scoping ───────────────────────────

describe("payment flips only the order's own cart", () => {
  it("another checkout_started cart with the same email is left alone", async () => {
    seedVariant("v1");
    const a = await cartWith("sa", "v1");
    const b = await cartWith("sb", "v1");
    const { orderId } = await checkout(a.id, { email: "s@x.com" });
    await checkout(b.id, { email: "s@x.com" });
    await orders.markPaid({ orderId, providerChargeId: "ch_a" });
    expect(cartStatus(a.id)).toBe("ordered");
    expect(cartStatus(b.id)).toBe("checkout_started");
  });
});

describe("carts are not shared across accounts", () => {
  it("a signed-out visitor does not get the previous account's cart", async () => {
    seedVariant("v1");
    const mine = await carts.ensureCart({ sessionId: "s1", userId: "user-a" });
    await carts.addItem({ cartId: mine.id, variantId: "v1", quantity: 1 });

    expect(await carts.findCart({ sessionId: "s1", userId: null })).toBeNull();
    const guest = await carts.ensureCart({ sessionId: "s1", userId: null });
    expect(guest.id).not.toBe(mine.id);
    expect(await carts.listCartItems(guest.id)).toHaveLength(0);

    const other = await carts.ensureCart({ sessionId: "s1", userId: "user-b" });
    expect(other.userId).toBe("user-b");
  });

  it("a guest cart is still upgraded on sign-in", async () => {
    const guest = await carts.ensureCart({ sessionId: "s1", userId: null });
    const signedIn = await carts.ensureCart({ sessionId: "s1", userId: "u1" });
    expect(signedIn.id).toBe(guest.id);
    expect(signedIn.userId).toBe("u1");
  });

  it("the order's customer comes from the request, not the cart", async () => {
    seedVariant("v1");
    const cart = await cartWith("s1", "v1");
    sqlite.prepare(`UPDATE shop_carts SET user_id = 'user-a'`).run();
    const { orderId } = await checkout(cart.id, { userId: null });
    expect(orderRow(orderId).user_id).toBeNull();
    expect(orderRow(orderId).cart_id).toBe(cart.id);
  });

  it("reading a cart never inserts one", async () => {
    expect(
      await carts.findCart({ sessionId: "nobody", userId: null }),
    ).toBeNull();
    expect(
      sqlite.prepare(`SELECT count(*) AS n FROM shop_carts`).get(),
    ).toEqual({ n: 0 });
  });
});

describe("order lookup by email", () => {
  it("matches regardless of the email's case", async () => {
    seedVariant("v1");
    const cart = await cartWith("s1", "v1");
    const { orderNumber } = await checkout(cart.id, {
      email: "Foo@Example.com",
    });
    expect(
      await orders.getOrderByNumber(orderNumber, "foo@example.com"),
    ).not.toBeNull();
    expect(
      await orders.getOrderByNumber(orderNumber, "other@example.com"),
    ).toBeNull();
  });
});

// ─── Route wiring (source-level) ────────────────────────────
//
// The routes need a SvelteKit request context ($app/environment), so —
// like checkout-start.integration.node.test.ts — their wiring is pinned
// by reading the source; the behaviour itself is tested above.

const routeSource = (path: string) =>
  readFileSync(
    new URL(`../../routes/${path}`, import.meta.url).pathname,
    "utf8",
  );

describe("route wiring", () => {
  const start = routeSource("api/shop/checkout/start/+server.ts");
  const pay = routeSource("api/shop/checkout/pay/+server.ts");

  it("checkout/start validates prices and availability before pricing", () => {
    expect(start.indexOf("assertReadyForCheckout(")).toBeGreaterThan(-1);
    expect(start.indexOf("assertReadyForCheckout(")).toBeLessThan(
      start.indexOf("quoteCart("),
    );
  });

  it("checkout/start requires an address for goods that ship, with an opt-out", () => {
    expect(start).toMatch(/shippingContext\.needsShipping/);
    expect(start).toMatch(/SHIPPING_ADDRESS_REQUIRED/);
    expect(start).toMatch(/SHOP_SHIPPING_ADDRESS_OPTIONAL !== "true"/);
  });

  it("checkout/start takes the customer from the request and lowercases the email", () => {
    expect(start).toMatch(
      /userId: locals\.user\?\.id \?\? null,\s+providerName/,
    );
    expect(start).toMatch(/\.toLowerCase\(\)/);
    expect(start).toMatch(/discounts: orderDiscounts,/);
  });

  it("checkout/start releases the checkout when the order cannot be written", () => {
    expect(start).toMatch(/abortCheckout\(cart\.id\)/);
    expect(start).toMatch(/DISCOUNT_UNAVAILABLE/);
  });

  it("checkout/pay re-takes lapsed holds before any charge is created", () => {
    const reacquire = pay.indexOf("reacquireOrderHolds(");
    expect(reacquire).toBeGreaterThan(-1);
    expect(reacquire).toBeLessThan(pay.indexOf("createQrCharge(chargeInput)"));
    expect(reacquire).toBeLessThan(pay.indexOf("createCharge(chargeInput)"));
  });

  it("GET handlers and page loads never create cart rows", () => {
    for (const path of [
      "api/shop/shipping/quotes/+server.ts",
      "(www)/[locale]/cart/+page.server.ts",
      "(www)/[locale]/checkout/+page.server.ts",
      "(www)/+layout.server.ts",
    ]) {
      let src = routeSource(path);
      if (path === "(www)/[locale]/cart/+page.server.ts") {
        // The one exception is the `restore` form action (a POST, never
        // the load): a recovery-email link's button copies items into
        // the visitor's own cart, so it may create one, and only after
        // the signed token checks out.
        const actionsAt = src.indexOf("export const actions");
        expect(actionsAt, "restore is a form action").toBeGreaterThan(-1);
        const action = src.slice(actionsAt);
        const verified = action.indexOf("verifyRestoreToken(");
        expect(verified).toBeGreaterThan(-1);
        expect(action.indexOf(".ensureCart(")).toBeGreaterThan(verified);
        src = src.slice(0, actionsAt);
      }
      expect(src, path).not.toMatch(/\.ensureCart\(/);
      expect(src, path).not.toMatch(/= ensureCartSession\(/);
    }
    const cartApi = routeSource("api/shop/cart/+server.ts");
    const get = cartApi.slice(
      cartApi.indexOf("export const GET"),
      cartApi.indexOf("export const POST"),
    );
    expect(get).not.toMatch(/\.ensureCart\(/);
    expect(get).toMatch(/findCart\(/);
  });

  it("the cron sweep expires stale pending orders", () => {
    expect(routeSource("api/shop/cron/sweep/+server.ts")).toMatch(
      /expireStalePendingOrders\(/,
    );
  });
});
