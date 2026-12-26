import type Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { CartService } from "./cart-service";
import { createDiscount, validateDiscount } from "./discount-service";
import { OrderService } from "./order-service";
import { settleBeamPayment } from "./beam-settle.server";

/**
 * #111: failure injected at each step of the paid-order flow.
 *
 * The flow after a provider reports success:
 *
 *   1. CAS flip pending -> paid           (the only step that decides)
 *   2. read the order's lines and linked stock holds
 *   3. commit inventory: claim each hold on the ledger, move the stock
 *   4. flip the order's cart to `ordered`
 *   5. finalise the discount use
 *   6. emit `order.paid`, write the timeline row
 *   7. (caller) receipt, operator notification, purchase analytics
 *
 * Step 1 is a compare-and-swap, so only one delivery "wins"; steps 3-7
 * are winner-only. A failure after the flip therefore cannot be retried
 * by the provider's redelivery: the redelivery sees an already-paid order
 * (`justPaid: false`) and skips every winner-only step. So the contract
 * these tests pin is: once the flip is won, every later step is
 * best-effort, a failure in one never skips the others, and the caller
 * always gets `justPaid: true` (receipt and notification still go out).
 * A redelivery afterwards changes nothing.
 *
 * Assertions are on REAL state (order axes, inventory levels, the hold
 * ledger, discount redemptions, cart status, timeline rows) on the real
 * migrations, not on spy call counts. Faults are injected at the D1
 * statement level, which is where production failures happen (a D1
 * error, a constraint, a timeout).
 */

type Fault = { match: RegExp; times: number };
let faults: Fault[] = [];

/** Fail matching statements (async, like D1) while their budget lasts. */
function faulty(inner: D1Database): D1Database {
  const check = (sql: string) => {
    const f = faults.find((x) => x.times > 0 && x.match.test(sql));
    if (!f) return;
    f.times -= 1;
    throw new Error(`injected D1 failure: ${f.match}`);
  };
  const wrap = (sql: string, stmt: D1PreparedStatement): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => wrap(sql, stmt.bind(...p)),
      all: async () => (check(sql), stmt.all()),
      run: async () => (check(sql), stmt.run()),
      first: async (col?: string) => (
        check(sql),
        col ? stmt.first(col) : stmt.first()
      ),
      raw: async () => (check(sql), stmt.raw()),
    }) as unknown as D1PreparedStatement;
  return {
    ...inner,
    prepare: (sql: string) => wrap(sql, inner.prepare(sql)),
    batch: (stmts: D1PreparedStatement[]) => inner.batch(stmts),
  } as unknown as D1Database;
}

let sqlite: Database.Database;
let d1: D1Database;
let carts: CartService;
let emitted: string[];
let emitterThrows: boolean;

const orderSvc = () =>
  new OrderService(d1, {
    emitEvent: (event) => {
      if (event !== "order.paid") return;
      if (emitterThrows) throw new Error("injected emitter failure");
      emitted.push(event);
    },
  });

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = faulty(d1Shim(sqlite));
  carts = new CartService(d1);
  faults = [];
  emitted = [];
  emitterThrows = false;
  // Every injected failure is logged by the code under test; keep the
  // test output readable.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  sqlite.close();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const NOW = new Date().toISOString();

function seedVariant(id: string, onHand = 10) {
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES (?, ?, 'active', ?, ?)`,
    )
    .run(`prod-${id}`, `prod-${id}`, NOW, NOW);
  sqlite
    .prepare(
      `INSERT INTO shop_product_variants
         (id, product_id, status, title_cached, price_satang, requires_shipping)
       VALUES (?, ?, 'active', 'Default', 10000, 0)`,
    )
    .run(id, `prod-${id}`);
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
    .run(`inv-${id}`, onHand);
}

/**
 * A pending order for 2 x v1 with a single-use discount, exactly as
 * checkout/start leaves it: stock held and linked to the order, the
 * discount use reserved, the cart in `checkout_started`.
 */
async function pendingOrder() {
  seedVariant("v1");
  const discountId = await createDiscount(d1, {
    code: "ONCE",
    kind: "fixed_satang",
    valueSatang: 1000,
    maxRedemptions: 1,
  });
  const cart = await carts.ensureCart({ sessionId: "sess-1", userId: null });
  await carts.addItem({ cartId: cart.id, variantId: "v1", quantity: 2 });
  await carts.assertReadyForCheckout(cart.id);
  const { reservations } = await carts.startCheckout({
    cartId: cart.id,
    email: "buyer@example.com",
  });
  const { orderId } = await orderSvc().createFromCart({
    cartId: cart.id,
    email: "buyer@example.com",
    providerName: "beam",
    discountSatang: 1000,
    discountId,
    userId: null,
  });
  await carts.linkHoldsToOrder(
    reservations.map((r) => r.cartItemId),
    orderId,
  );
  return { orderId, cartId: cart.id, discountId };
}

function state(o: { orderId: string; cartId: string; discountId: string }) {
  const order = sqlite
    .prepare(
      `SELECT status, financial_status AS financial, provider_charge_id AS charge,
              paid_at AS paidAt
         FROM shop_orders WHERE id = ?`,
    )
    .get(o.orderId) as {
    status: string;
    financial: string;
    charge: string | null;
    paidAt: string | null;
  };
  return {
    order,
    level: sqlite
      .prepare(
        `SELECT on_hand AS onHand, reserved FROM shop_inventory_levels WHERE item_id = 'inv-v1'`,
      )
      .get() as { onHand: number; reserved: number },
    holds: sqlite
      .prepare(
        `SELECT quantity, release_reason AS reason, released_at IS NOT NULL AS released
           FROM shop_inventory_reservations WHERE order_id = ?`,
      )
      .all(o.orderId) as Array<{
      quantity: number;
      reason: string | null;
      released: number;
    }>,
    redemptions: (
      sqlite
        .prepare(
          `SELECT status FROM shop_discount_redemptions WHERE discount_id = ?`,
        )
        .all(o.discountId) as Array<{ status: string }>
    ).map((r) => r.status),
    cart: (
      sqlite
        .prepare(`SELECT status FROM shop_carts WHERE id = ?`)
        .get(o.cartId) as { status: string }
    ).status,
    timeline: (
      sqlite
        .prepare(
          `SELECT kind, message FROM shop_order_events WHERE order_id = ? ORDER BY created_at`,
        )
        .all(o.orderId) as Array<{ kind: string; message: string | null }>
    ).map((e) => e.kind),
    notes: (
      sqlite
        .prepare(
          `SELECT message FROM shop_order_events WHERE order_id = ? AND kind = 'note'`,
        )
        .all(o.orderId) as Array<{ message: string }>
    ).map((e) => e.message),
  };
}

const pay = (orderId: string, charge = "ch_1") =>
  orderSvc().markPaid({ orderId, providerChargeId: charge });

/** The state every successful payment of `pendingOrder()` ends in. */
const PAID = {
  order: {
    status: "paid",
    financial: "paid",
    charge: "ch_1",
    paidAt: expect.any(String),
  },
  level: { onHand: 8, reserved: 0 },
  holds: [{ quantity: 2, reason: "committed", released: 1 }],
  redemptions: ["redeemed"],
  cart: "ordered",
};

describe("paid-order flow: no failure (baseline)", () => {
  it("pays once; a redelivery changes nothing", async () => {
    const o = await pendingOrder();
    expect(state(o)).toMatchObject({
      level: { onHand: 10, reserved: 2 },
      redemptions: ["reserved"],
      cart: "checkout_started",
    });

    const first = await pay(o.orderId);
    expect(first.justPaid).toBe(true);
    const after = state(o);
    expect(after).toMatchObject(PAID);
    expect(after.timeline).toEqual(["created", "paid"]);
    expect(emitted).toEqual(["order.paid"]);

    const again = await pay(o.orderId, "ch_redelivered");
    expect(again.justPaid).toBe(false);
    expect(state(o)).toEqual(after);
    expect(emitted).toEqual(["order.paid"]);
  });
});

describe("paid-order flow: a failing step never undoes or skips the rest", () => {
  /**
   * Each row fails one step for the whole call. The order must end paid,
   * every OTHER step must have run, the caller must get justPaid: true
   * (so the receipt and notification still go out), and a redelivery
   * afterwards must change nothing.
   */
  const cases: Array<{
    step: string;
    inject: () => void;
    expected: Record<string, unknown>;
    note?: RegExp;
  }> = [
    {
      step: "2. reading the order's lines/holds after the flip",
      inject: () =>
        faults.push({
          match: /from "shop_inventory_reservations"/,
          times: 1,
        }),
      // The stock was not moved: the hold is still live, so the units
      // stay reserved (not resold) and the operator is told.
      expected: {
        ...PAID,
        level: { onHand: 10, reserved: 2 },
        holds: [{ quantity: 2, reason: null, released: 0 }],
      },
      note: /inventory/i,
    },
    {
      step: "3a. claiming the stock hold on the ledger",
      inject: () =>
        faults.push({
          match: /UPDATE shop_inventory_reservations/,
          times: Infinity,
        }),
      expected: {
        ...PAID,
        level: { onHand: 10, reserved: 2 },
        holds: [{ quantity: 2, reason: null, released: 0 }],
      },
      note: /inventory/i,
    },
    {
      step: "3b. moving the stock (inventory level update)",
      inject: () =>
        faults.push({
          match: /UPDATE shop_inventory_levels/,
          times: Infinity,
        }),
      // The hold was claimed, so no later sweep can hand the units back
      // to the shelf and no redelivery can move them twice; the levels
      // are off by this sale and the operator is told to adjust them.
      expected: {
        ...PAID,
        level: { onHand: 10, reserved: 2 },
        holds: [{ quantity: 2, reason: "committed", released: 1 }],
      },
      note: /inventory/i,
    },
    {
      step: "4. flipping the cart to ordered",
      inject: () =>
        faults.push({ match: /^update "shop_carts"/i, times: Infinity }),
      expected: { ...PAID, cart: "checkout_started" },
    },
    {
      step: "5. finalising the discount use",
      inject: () =>
        faults.push({
          match: /shop_discount_redemptions/,
          times: Infinity,
        }),
      // Still `reserved`, which counts against the cap like `redeemed`:
      // the single-use code cannot be used again (asserted below).
      expected: { ...PAID, redemptions: ["reserved"] },
    },
    {
      step: "6a. writing the timeline row",
      inject: () =>
        faults.push({
          match: /^insert into "shop_order_events"/i,
          times: Infinity,
        }),
      expected: PAID,
    },
    {
      step: "6b. the order.paid emitter throwing",
      inject: () => {
        emitterThrows = true;
      },
      expected: PAID,
    },
  ];

  for (const c of cases) {
    it(c.step, async () => {
      const o = await pendingOrder();
      c.inject();

      const first = await pay(o.orderId);
      expect(first.justPaid).toBe(true);
      expect(first.status).toBe("paid");
      expect(first.items.map((i) => [i.variantId, i.quantity])).toEqual([
        ["v1", 2],
      ]);
      const after = state(o);
      expect(after).toMatchObject(c.expected);
      if (c.note) {
        expect(after.notes.some((n) => c.note!.test(n))).toBe(true);
      }

      // The provider redelivers (the fault may or may not still be
      // there): nothing moves twice, nothing is recorded twice.
      const again = await pay(o.orderId, "ch_redelivered");
      expect(again.justPaid).toBe(false);
      faults = [];
      emitterThrows = false;
      const third = await pay(o.orderId, "ch_redelivered_2");
      expect(third.justPaid).toBe(false);
      expect(state(o)).toEqual(after);
    });
  }

  it("a discount whose finalise failed still cannot be used again", async () => {
    const o = await pendingOrder();
    faults.push({ match: /shop_discount_redemptions/, times: Infinity });
    await pay(o.orderId);
    faults = [];
    expect(
      await validateDiscount(d1, {
        code: "ONCE",
        subtotalSatang: 10000,
        shippingSatang: 0,
        userEmail: "someone-else@example.com",
      }),
    ).toMatchObject({ ok: false, reason: "MAX_REDEMPTIONS_HIT" });
  });

  it("a failing flip itself leaves the order pending and payable by the redelivery", async () => {
    const o = await pendingOrder();
    faults.push({
      // The flip (PR 7: legacy status derived from the fulfilment axis).
      match: /^\s*UPDATE shop_orders\s+SET status = CASE fulfillment_status/,
      times: 1,
    });
    await expect(pay(o.orderId)).rejects.toThrow(/injected/);
    expect(state(o)).toMatchObject({
      order: { financial: "pending", paidAt: null },
      level: { onHand: 10, reserved: 2 },
      redemptions: ["reserved"],
      cart: "checkout_started",
    });
    // The provider sees the 5xx and redelivers; this time it lands.
    const retry = await pay(o.orderId);
    expect(retry.justPaid).toBe(true);
    expect(state(o)).toMatchObject(PAID);
    expect(emitted).toEqual(["order.paid"]);
  });
});

describe("paid-order flow: webhook redelivery in the middle of a failure", () => {
  it("a delivery that hits a transient fault still completes every step; the redelivery is a no-op", async () => {
    const o = await pendingOrder();
    // A transient D1 error on the cart flip, gone by the redelivery.
    faults.push({ match: /^update "shop_carts"/i, times: 1 });

    const first = await pay(o.orderId);
    // The winner reports the payment as new, so the caller sends the
    // receipt and the operator notification exactly once.
    expect(first.justPaid).toBe(true);
    const afterFirst = state(o);
    expect(afterFirst).toMatchObject({ ...PAID, cart: "checkout_started" });
    expect(afterFirst.timeline).toEqual(["created", "paid"]);
    expect(emitted).toEqual(["order.paid"]);

    const redelivery = await pay(o.orderId, "ch_redelivered");
    expect(redelivery.justPaid).toBe(false);
    expect(state(o)).toEqual(afterFirst);
    expect(emitted).toEqual(["order.paid"]);
  });

  it("two deliveries racing while a step fails: one winner, stock moved once", async () => {
    const o = await pendingOrder();
    faults.push({ match: /shop_discount_redemptions/, times: Infinity });
    const results = await Promise.all([
      pay(o.orderId, "ch_a"),
      pay(o.orderId, "ch_b"),
    ]);
    expect(results.filter((r) => r.justPaid)).toHaveLength(1);
    expect(state(o)).toMatchObject({
      level: { onHand: 8, reserved: 0 },
      holds: [{ quantity: 2, reason: "committed", released: 1 }],
      cart: "ordered",
    });
    expect(emitted).toEqual(["order.paid"]);
  });
});

describe("paid-order flow: receipt and notification failures (Beam settle)", () => {
  const settleCtx = () => ({
    env: {
      DB: d1,
      RESEND_API_KEY: "re_test",
      RESEND_FROM: "shop@example.com",
      PUBLIC_SITE_URL: "https://shop.example.com",
    } as unknown as App.Platform["env"],
    content: {
      getSettings: async () => {
        throw new Error("injected settings failure");
      },
    } as unknown as Parameters<typeof settleBeamPayment>[0]["content"],
    url: new URL("https://shop.example.com/api/shop/webhook/beam"),
    request: new Request("https://shop.example.com/api/shop/webhook/beam", {
      method: "POST",
    }),
  });

  const orderRow = (orderId: string) =>
    sqlite
      .prepare(
        `SELECT id, order_number AS orderNumber, total_satang AS totalSatang,
                provider_charge_id AS providerChargeId, provider_name AS providerName
           FROM shop_orders WHERE id = ?`,
      )
      .get(orderId) as Parameters<typeof settleBeamPayment>[1];

  it("the order settles paid when email and LINE both fail; a redelivery sends nothing", async () => {
    const o = await pendingOrder();
    const fetchMock = vi.fn().mockRejectedValue(new Error("network down"));
    vi.stubGlobal("fetch", fetchMock);

    const paid = await settleBeamPayment(
      settleCtx(),
      orderRow(o.orderId),
      "ch_1",
    );
    expect(paid.justPaid).toBe(true);
    // Let the background receipt/notification tasks run and fail.
    await new Promise((r) => setTimeout(r, 20));
    expect(fetchMock).toHaveBeenCalled();
    const after = state(o);
    expect(after).toMatchObject(PAID);

    fetchMock.mockClear();
    const again = await settleBeamPayment(
      settleCtx(),
      orderRow(o.orderId),
      "ch_1",
    );
    await new Promise((r) => setTimeout(r, 20));
    expect(again.justPaid).toBe(false);
    // Winner-only: no second receipt or notification attempt.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(state(o)).toEqual(after);
  });
});
