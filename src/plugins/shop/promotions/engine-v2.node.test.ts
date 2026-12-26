/**
 * Promotions v2 engine — the v2 types and stacking. Golden values are
 * worked out by hand; properties (fast-check) check conservation, the
 * per-line bounds and order independence for mixed stacks.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeTotals } from "../totals";
import { evaluatePromotions, lineDiscountsOf } from "./engine";
import type {
  Candidate,
  CombinesWith,
  EngineInput,
  EngineLine,
  PromotionV2,
  TargetSet,
} from "./types";

const NOW = "2027-01-10T10:00:00.000Z";
const ALL: CombinesWith = { product: true, order: true, shipping: true };

function line(
  id: string,
  unit: number,
  qty = 1,
  extra: Partial<EngineLine> = {},
): EngineLine {
  return {
    id,
    variantId: `v_${id}`,
    productId: `p_${id}`,
    sku: id.toUpperCase(),
    collectionIds: [],
    unitPriceSatang: unit,
    quantity: qty,
    onSale: false,
    isGift: false,
    ...extra,
  };
}

function targets(t: Partial<TargetSet>): TargetSet {
  return {
    scope: "all",
    productIds: [],
    variantIds: [],
    variantSkus: [],
    collectionIds: [],
    excludeVariantIds: [],
    excludeVariantSkus: [],
    excludeOnSale: false,
    ...t,
  };
}

function promo(
  p: Partial<PromotionV2> & Pick<PromotionV2, "id" | "type" | "class">,
): PromotionV2 {
  return {
    engineVersion: 2,
    method: "automatic",
    code: `AUTO-${p.id}`,
    value: null,
    minSubtotalSatang: null,
    startsAt: null,
    endsAt: null,
    active: true,
    maxRedemptions: null,
    maxPerCustomer: null,
    combinesWith: null,
    priority: 0,
    createdAt: "2026-12-01T00:00:00.000Z",
    ...p,
  };
}

const cand = (
  promotion: PromotionV2,
  extra: Partial<Candidate> = {},
): Candidate => ({
  promotion,
  usage: { total: 0, perCustomer: 0, perCode: null },
  ...extra,
});

function input(
  lines: EngineLine[],
  candidates: Candidate[],
  extra: Partial<EngineInput> = {},
): EngineInput {
  return {
    lines,
    shipping: { satang: 5000, country: "TH" },
    customer: { email: "a@example.com", paidOrderCount: 0 },
    candidates,
    now: NOW,
    ...extra,
  };
}

const pct = (percent: number, max: number | null = null) => ({
  kind: "percent" as const,
  percent,
  fixedSatang: null,
  maxDiscountSatang: max,
});
const fixed = (satang: number, each = false) => ({
  kind: "fixed" as const,
  percent: null,
  fixedSatang: satang,
  maxDiscountSatang: null,
  appliesOnEachItem: each,
});

describe("amount off products", () => {
  const cart = [
    line("a", 45000, 2, { collectionIds: ["col_new"] }),
    line("b", 129000, 1),
    line("c", 30000, 1, { collectionIds: ["col_new"], onSale: true }),
  ];

  it("20% off a collection, sale items excluded: 20% × 900.00 = 180.00, all on line a", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(
          promo({
            id: "p1",
            type: "amount_off_products",
            class: "product",
            value: pct(20),
            targets: targets({
              scope: "collections",
              collectionIds: ["col_new"],
              excludeOnSale: true,
            }),
          }),
        ),
      ]),
    );
    expect(r.applied).toHaveLength(1);
    expect(r.applied[0].amountSatang).toBe(18000);
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "a", satang: 18000 },
      { lineId: "b", satang: 0 },
      { lineId: "c", satang: 0 },
    ]);
  });

  it("฿100 off each item of a SKU, clamped to the unit price", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(
          promo({
            id: "p2",
            type: "amount_off_products",
            class: "product",
            value: fixed(40000, true),
            targets: targets({ scope: "variants", variantSkus: ["A", "C"] }),
          }),
        ),
      ]),
    );
    // a: 2 × 400.00; c: min(400.00, 300.00) = 300.00
    expect(r.discountSatang).toBe(80000 + 30000);
  });

  it("a percent cap ('12.5% up to ฿100') and half-up rounding in basis points", () => {
    const one = [line("x", 333, 1)];
    const r = evaluatePromotions(
      input(one, [
        cand(
          promo({
            id: "p3",
            type: "amount_off_products",
            class: "product",
            value: pct(12.5),
            targets: targets({}),
          }),
        ),
      ]),
    );
    // 333 × 0.125 = 41.625 → 42
    expect(r.discountSatang).toBe(42);
    const capped = evaluatePromotions(
      input(cart, [
        cand(
          promo({
            id: "p4",
            type: "amount_off_products",
            class: "product",
            value: pct(12.5, 10000),
            targets: targets({}),
          }),
        ),
      ]),
    );
    expect(capped.discountSatang).toBe(10000);
  });

  it("nothing matching: CONDITIONS_NOT_MET for a code", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(
          promo({
            id: "p5",
            method: "code",
            code: "SET-1",
            type: "amount_off_products",
            class: "product",
            value: pct(10),
            targets: targets({ scope: "products", productIds: ["nope"] }),
          }),
        ),
      ]),
    );
    expect(r.applied).toEqual([]);
    expect(r.rejected).toEqual([
      { discountId: "p5", reason: "CONDITIONS_NOT_MET" },
    ]);
  });
});

describe("buy X get Y", () => {
  const bogo = (extra: Partial<PromotionV2> = {}) =>
    promo({
      id: "bx",
      type: "buy_x_get_y",
      class: "product",
      conditions: {
        minQuantity: null,
        buys: {
          items: targets({ scope: "collections", collectionIds: ["tee"] }),
          quantity: 2,
          amountSatang: null,
        },
        tiers: null,
      },
      bxgy: {
        items: targets({ scope: "collections", collectionIds: ["tee"] }),
        quantity: 1,
        percent: 100,
      },
      ...extra,
    });

  it("buy 2 get 1 free: the cheapest of three is free", () => {
    const cart = [
      line("t1", 50000, 1, { collectionIds: ["tee"] }),
      line("t2", 40000, 1, { collectionIds: ["tee"] }),
      line("t3", 30000, 1, { collectionIds: ["tee"] }),
    ];
    const r = evaluatePromotions(input(cart, [cand(bogo())]));
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "t1", satang: 0 },
      { lineId: "t2", satang: 0 },
      { lineId: "t3", satang: 30000 },
    ]);
  });

  it("repeats per full set, up to uses_per_order_limit", () => {
    const cart = [line("t", 30000, 7, { collectionIds: ["tee"] })];
    expect(evaluatePromotions(input(cart, [cand(bogo())])).discountSatang).toBe(
      2 * 30000,
    );
    expect(
      evaluatePromotions(input(cart, [cand(bogo({ usesPerOrderLimit: 1 }))]))
        .discountSatang,
    ).toBe(30000);
  });

  it("two items only: no reward yet (CONDITIONS_NOT_MET)", () => {
    const cart = [line("t", 30000, 2, { collectionIds: ["tee"] })];
    const r = evaluatePromotions(
      input(cart, [cand(bogo({ method: "code", code: "SET-B" }))]),
    );
    expect(r.applied).toEqual([]);
    expect(r.rejected[0].reason).toBe("CONDITIONS_NOT_MET");
  });

  it("50% off the reward, half up per unit", () => {
    const cart = [line("t", 30001, 3, { collectionIds: ["tee"] })];
    const r = evaluatePromotions(
      input(cart, [
        cand(
          bogo({
            bxgy: {
              items: targets({ scope: "collections", collectionIds: ["tee"] }),
              quantity: 1,
              percent: 50,
            },
          }),
        ),
      ]),
    );
    expect(r.discountSatang).toBe(15001); // 30001 / 2 = 15000.5 → 15001
  });
});

describe("gifts", () => {
  const gwp = (extra: Partial<PromotionV2> = {}) =>
    promo({
      id: "g1",
      type: "gift_with_purchase",
      class: "product",
      minSubtotalSatang: 150000,
      gift: {
        variantId: "v_mini",
        quantity: 1,
        unitPriceSatang: 35000,
        inStock: true,
        whenOutOfStock: "skip",
      },
      ...extra,
    });

  it("qualifies without the gift line: asks to add it, benefit counts the gift", () => {
    const r = evaluatePromotions(input([line("a", 160000)], [cand(gwp())]));
    expect(r.giftsToAdd).toEqual([
      {
        discountId: "g1",
        variantId: "v_mini",
        quantity: 1,
        unitPriceSatang: 35000,
      },
    ]);
    expect(r.applied[0]).toMatchObject({ discountId: "g1", amountSatang: 0 });
  });

  it("with the gift line: 100% allocation on it, nothing else", () => {
    const lines = [
      line("a", 160000),
      line("gift", 35000, 1, {
        variantId: "v_mini",
        isGift: true,
        giftDiscountId: "g1",
      }),
    ];
    const r = evaluatePromotions(input(lines, [cand(gwp())]));
    expect(r.giftsToAdd).toEqual([]);
    expect(r.giftsToRemove).toEqual([]);
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "a", satang: 0 },
      { lineId: "gift", satang: 35000 },
    ]);
    const t = computeTotals({
      lines: lines.map((l) => ({
        id: l.id,
        amountSatang: l.unitPriceSatang * l.quantity,
      })),
      shippingSatang: 5000,
      discountSatang: r.discountSatang,
      lineDiscounts: lineDiscountsOf(
        r,
        lines.map((l) => l.id),
      ),
      shippingDiscountSatang: r.shippingDiscountSatang,
      tax: { enabled: true, ratePct: 7, pricesIncludeTax: true },
    });
    expect(t.totalSatang).toBe(160000 + 5000);
  });

  it("a gift line above the reward quantity: only the reward's units are free", () => {
    const lines = [
      line("a", 160000),
      line("gift", 35000, 3, {
        variantId: "v_mini",
        isGift: true,
        giftDiscountId: "g1",
      }),
    ];
    const r = evaluatePromotions(input(lines, [cand(gwp())]));
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "a", satang: 0 },
      { lineId: "gift", satang: 35000 },
    ]);
    expect(r.discountSatang).toBe(35000);
  });

  it("the condition fails: the gift line is removed", () => {
    const lines = [
      line("a", 100000),
      line("gift", 35000, 1, {
        variantId: "v_mini",
        isGift: true,
        giftDiscountId: "g1",
      }),
    ];
    const r = evaluatePromotions(input(lines, [cand(gwp())]));
    expect(r.applied).toEqual([]);
    expect(r.giftsToRemove).toEqual(["gift"]);
    // Listed for every candidate; the storefront shows codes' reasons only.
    expect(r.rejected).toEqual([
      { discountId: "g1", reason: "SUBTOTAL_TOO_LOW" },
    ]);
  });

  it("out of stock or declined: not offered", () => {
    const out = evaluatePromotions(
      input(
        [line("a", 160000)],
        [
          cand(
            gwp({
              method: "code",
              code: "SET-G",
              gift: {
                variantId: "v_mini",
                quantity: 1,
                unitPriceSatang: 35000,
                inStock: false,
                whenOutOfStock: "skip",
              },
            }),
          ),
        ],
      ),
    );
    expect(out.rejected).toEqual([
      { discountId: "g1", reason: "GIFT_OUT_OF_STOCK" },
    ]);
    const declined = evaluatePromotions(
      input([line("a", 160000)], [cand(gwp())], { declinedGifts: ["g1"] }),
    );
    expect(declined.giftsToAdd).toEqual([]);
  });

  it("an order discount never touches the gift line", () => {
    const lines = [
      line("a", 160000),
      line("gift", 35000, 1, {
        variantId: "v_mini",
        isGift: true,
        giftDiscountId: "g1",
      }),
    ];
    const r = evaluatePromotions(
      input(lines, [
        cand(gwp({ combinesWith: ALL })),
        cand(
          promo({
            id: "o1",
            type: "amount_off_order",
            class: "order",
            value: pct(10),
            combinesWith: ALL,
          }),
        ),
      ]),
    );
    expect(r.applied.map((a) => a.discountId)).toEqual(["g1", "o1"]);
    expect(r.applied[1].lineAllocations).toEqual([
      { lineId: "a", satang: 16000 },
      { lineId: "gift", satang: 0 },
    ]);
  });
});

describe("stacking", () => {
  const cart = [line("a", 100000, 1), line("b", 50000, 2)];
  const prod = (
    id: string,
    cw: CombinesWith | null,
    extra: Partial<PromotionV2> = {},
  ) =>
    promo({
      id,
      type: "amount_off_products",
      class: "product",
      value: pct(10),
      targets: targets({ scope: "variants", variantSkus: ["A"] }),
      combinesWith: cw,
      ...extra,
    });
  const order = (
    id: string,
    cw: CombinesWith | null,
    extra: Partial<PromotionV2> = {},
  ) =>
    promo({
      id,
      type: "amount_off_order",
      class: "order",
      value: pct(10),
      combinesWith: cw,
      ...extra,
    });
  const ship = (
    id: string,
    cw: CombinesWith | null,
    extra: Partial<PromotionV2> = {},
  ) =>
    promo({
      id,
      type: "free_shipping",
      class: "shipping",
      combinesWith: cw,
      ...extra,
    });

  it("product → order → shipping, each on what's left", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(ship("s", ALL)),
        cand(order("o", ALL)),
        cand(prod("p", ALL)),
      ]),
    );
    expect(r.applied.map((a) => a.discountId)).toEqual(["p", "o", "s"]);
    // p: 10% of 1,000.00 = 100.00 on a. o: 10% of (900.00 + 1,000.00) = 190.00. s: 50.00.
    expect(r.applied.map((a) => a.amountSatang)).toEqual([10000, 19000, 5000]);
    expect(r.discountSatang).toBe(34000);
    expect(r.shippingDiscountSatang).toBe(5000);
  });

  it("mutual: one side not allowing the other's class → best of the two alone", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(prod("p", { product: false, order: true, shipping: true })),
        cand(order("o", { product: false, order: false, shipping: true }), {}),
      ]),
    );
    expect(r.applied.map((a) => a.discountId)).toEqual(["o"]);
  });

  it("a typed code that can't stack with the better automatic says NOT_COMBINABLE", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(order("auto20", null, { value: pct(20) })),
        cand(
          order(
            "code5",
            { product: true, order: false, shipping: true },
            { method: "code", code: "SET-C", value: pct(5) },
          ),
        ),
      ]),
    );
    expect(r.applied.map((a) => a.discountId)).toEqual(["auto20"]);
    expect(r.rejected).toEqual([
      { discountId: "code5", reason: "NOT_COMBINABLE" },
    ]);
  });

  it("one product discount per line: the stronger takes the line, the weaker the rest", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(prod("p10", ALL, { targets: targets({}) })),
        cand(prod("p30", ALL, { value: pct(30) })),
      ]),
    );
    const byId = Object.fromEntries(r.applied.map((a) => [a.discountId, a]));
    expect(byId.p30.lineAllocations).toEqual([
      { lineId: "a", satang: 30000 },
      { lineId: "b", satang: 0 },
    ]);
    expect(byId.p10.lineAllocations).toEqual([
      { lineId: "a", satang: 0 },
      { lineId: "b", satang: 10000 },
    ]);
  });

  it("a promotion never stacks with itself (two of its codes)", () => {
    const p20 = order("p20", ALL, { method: "code", value: pct(20) });
    const ref = (id: string, code: string) => ({
      redeemCode: {
        id,
        code,
        status: "active" as const,
        maxUses: 1,
        expiresAt: null,
        customerId: null,
        customerEmail: null,
        customerPhone: null,
      },
    });
    const r = evaluatePromotions(
      input(cart, [
        cand(p20, ref("rca", "RCA")),
        cand(p20, ref("rcb", "RCB")),
        cand(p20, ref("rcc", "RCC")),
      ]),
    );
    // 20% of 2,000.00 once, not three times.
    expect(r.applied).toHaveLength(1);
    expect(r.discountSatang).toBe(40000);
  });

  it("never two shipping discounts", () => {
    const r = evaluatePromotions(
      input(cart, [cand(ship("s1", ALL)), cand(ship("s2", ALL))]),
    );
    expect(r.applied).toHaveLength(1);
  });
});

describe("gate (v2)", () => {
  const cart = [line("a", 100000)];
  const o = (extra: Partial<PromotionV2>) =>
    promo({
      id: "o",
      method: "code",
      code: "SET-X",
      type: "amount_off_order",
      class: "order",
      value: pct(10),
      ...extra,
    });
  const elig = (e: Partial<NonNullable<PromotionV2["eligibility"]>>) => ({
    customers: "all" as const,
    emails: [],
    phones: [],
    segment: null,
    signedInOnly: false,
    ...e,
  });
  const reason = (p: PromotionV2, extra: Partial<EngineInput> = {}) =>
    evaluatePromotions(input(cart, [cand(p)], extra)).rejected[0]?.reason ??
    null;

  it("local pause, sign-in, listed customers, first order, members", () => {
    expect(reason(o({ pausedLocally: true }))).toBe("PAUSED");
    expect(reason(o({ eligibility: elig({ signedInOnly: true }) }))).toBe(
      "SIGN_IN_REQUIRED",
    );
    expect(
      reason(
        o({
          eligibility: elig({ customers: "listed", emails: ["b@example.com"] }),
        }),
      ),
    ).toBe("NOT_ELIGIBLE");
    expect(
      reason(
        o({
          eligibility: elig({ customers: "listed", emails: ["a@example.com"] }),
        }),
      ),
    ).toBeNull();
    // Identity unknown yet: decided at checkout start.
    expect(
      reason(
        o({
          eligibility: elig({ customers: "listed", emails: ["b@example.com"] }),
        }),
        {
          customer: { paidOrderCount: null },
        },
      ),
    ).toBeNull();
    expect(
      reason(
        o({
          eligibility: elig({ customers: "segment", segment: "first_order" }),
        }),
        {
          customer: { email: "a@example.com", paidOrderCount: 2 },
        },
      ),
    ).toBe("FIRST_ORDER_ONLY");
    expect(
      reason(
        o({ eligibility: elig({ customers: "segment", segment: "members" }) }),
      ),
    ).toBe("SIGN_IN_REQUIRED");
  });

  it("free shipping: destination and rate limits", () => {
    const s = (rule: NonNullable<PromotionV2["shipping"]>) =>
      promo({
        id: "o",
        method: "code",
        code: "SET-S",
        type: "free_shipping",
        class: "shipping",
        shipping: rule,
      });
    expect(
      reason(s({ maxShippingSatang: 4000, countries: [], postcodes: [] })),
    ).toBe("CONDITIONS_NOT_MET");
    expect(
      reason(s({ maxShippingSatang: null, countries: ["LA"], postcodes: [] })),
    ).toBe("CONDITIONS_NOT_MET");
    expect(
      reason(s({ maxShippingSatang: 5000, countries: ["TH"], postcodes: [] })),
    ).toBeNull();
  });

  it("spend tiers: the highest tier met", () => {
    const tiers = promo({
      id: "t",
      type: "spend_tiers",
      class: "order",
      conditions: {
        minQuantity: null,
        buys: null,
        tiers: [
          { minSubtotalSatang: 50000, minQuantity: null, value: fixed(5000) },
          { minSubtotalSatang: 100000, minQuantity: null, value: fixed(15000) },
          { minSubtotalSatang: 200000, minQuantity: null, value: fixed(40000) },
        ],
      },
    });
    expect(evaluatePromotions(input(cart, [cand(tiers)])).discountSatang).toBe(
      15000,
    );
    expect(
      evaluatePromotions(input([line("z", 40000)], [cand(tiers)])).applied,
    ).toEqual([]);
  });
});

describe("properties (mixed stacks)", () => {
  const arbLines = fc
    .array(
      fc.record({
        unit: fc.integer({ min: 0, max: 500_000 }),
        qty: fc.integer({ min: 1, max: 6 }),
        col: fc.boolean(),
        sale: fc.boolean(),
      }),
      { minLength: 1, maxLength: 6 },
    )
    .map((ls) =>
      ls.map((l, i) =>
        line(`l${i}`, l.unit, l.qty, {
          collectionIds: l.col ? ["c"] : [],
          onSale: l.sale,
        }),
      ),
    );
  const arbPromos = fc.array(
    fc.oneof(
      fc.record({
        k: fc.constant("p"),
        v: fc.integer({ min: 1, max: 100 }),
        cw: fc.boolean(),
      }),
      fc.record({
        k: fc.constant("o"),
        v: fc.integer({ min: 1, max: 100 }),
        cw: fc.boolean(),
      }),
      fc.record({
        k: fc.constant("f"),
        v: fc.integer({ min: 1, max: 300_000 }),
        cw: fc.boolean(),
      }),
      fc.record({
        k: fc.constant("b"),
        v: fc.integer({ min: 1, max: 100 }),
        cw: fc.boolean(),
      }),
      fc.record({ k: fc.constant("s"), v: fc.constant(0), cw: fc.boolean() }),
    ),
    { maxLength: 6 },
  );
  function build(specs: { k: string; v: number; cw: boolean }[]): Candidate[] {
    return specs.map((s, i) => {
      const id = `d${i}`;
      const cw = s.cw ? ALL : null;
      const t = targets({
        scope: "collections",
        collectionIds: ["c"],
        excludeOnSale: true,
      });
      switch (s.k) {
        case "p":
          return cand(
            promo({
              id,
              type: "amount_off_products",
              class: "product",
              value: pct(s.v),
              targets: t,
              combinesWith: cw,
            }),
          );
        case "o":
          return cand(
            promo({
              id,
              type: "amount_off_order",
              class: "order",
              value: pct(s.v),
              combinesWith: cw,
            }),
          );
        case "f":
          return cand(
            promo({
              id,
              type: "amount_off_order",
              class: "order",
              value: fixed(s.v),
              combinesWith: cw,
            }),
          );
        case "b":
          return cand(
            promo({
              id,
              type: "buy_x_get_y",
              class: "product",
              conditions: {
                minQuantity: null,
                buys: { items: t, quantity: 1, amountSatang: null },
                tiers: null,
              },
              bxgy: { items: t, quantity: 1, percent: s.v },
              combinesWith: cw,
            }),
          );
        default:
          return cand(
            promo({
              id,
              type: "free_shipping",
              class: "shipping",
              combinesWith: cw,
            }),
          );
      }
    });
  }

  it("conservation, per-line bounds, totals accept it, order independence", () => {
    fc.assert(
      fc.property(
        arbLines,
        arbPromos,
        fc.integer({ min: 0, max: 20_000 }),
        (lines, specs, ship) => {
          const cands = build(specs);
          const inp = input(lines, cands, {
            shipping: { satang: ship, country: "TH" },
          });
          const r = evaluatePromotions(inp);
          let goods = 0;
          for (const a of r.applied) {
            const sum = a.lineAllocations.reduce((s, x) => s + x.satang, 0);
            expect(sum + a.shippingSatang).toBe(a.amountSatang);
            goods += sum;
          }
          expect(goods + r.shippingDiscountSatang).toBe(r.discountSatang);
          expect(r.shippingDiscountSatang).toBeLessThanOrEqual(ship);
          const per = lineDiscountsOf(
            r,
            lines.map((l) => l.id),
          );
          for (const p of per) {
            const l = lines.find((x) => x.id === p.id)!;
            expect(p.discountAllocatedSatang).toBeGreaterThanOrEqual(0);
            expect(p.discountAllocatedSatang).toBeLessThanOrEqual(
              l.unitPriceSatang * l.quantity,
            );
          }
          const t = computeTotals({
            lines: lines.map((l) => ({
              id: l.id,
              amountSatang: l.unitPriceSatang * l.quantity,
            })),
            shippingSatang: ship,
            discountSatang: r.discountSatang,
            lineDiscounts: per,
            shippingDiscountSatang: r.shippingDiscountSatang,
            tax: { enabled: true, ratePct: 7, pricesIncludeTax: false },
          });
          expect(t.discountSatang).toBe(r.discountSatang);
          const shuffled = evaluatePromotions({
            ...inp,
            lines: [...lines].reverse(),
            candidates: [...cands].reverse(),
          });
          expect(shuffled.discountSatang).toBe(r.discountSatang);
          expect(shuffled.applied.map((a) => a.discountId)).toEqual(
            r.applied.map((a) => a.discountId),
          );
        },
      ),
      { numRuns: 300 },
    );
  });
});
