/**
 * Promotions v2 engine, pure: unit tests and properties (fast-check).
 *
 * Golden values are worked out by hand from the documented formulas.
 */
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { computeTotals } from "../totals";
import { evaluatePromotions, lineDiscountsOf } from "./engine";
import { gateCandidate } from "./eligibility";
import { normalizeV1, type V1DiscountRow } from "./normalize";
import type {
  Candidate,
  EngineInput,
  EngineLine,
  EngineResult,
  PromotionV2,
  RedeemCodeRef,
} from "./types";

const NOW = "2027-01-10T10:00:00.000Z";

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

function v1(
  row: Partial<V1DiscountRow> & Pick<V1DiscountRow, "id" | "kind">,
): PromotionV2 {
  return normalizeV1({
    code: row.id.toUpperCase(),
    method: "code",
    valueSatang: null,
    valuePercent: null,
    maxRedemptions: null,
    maxPerCustomer: null,
    minOrderSatang: null,
    startsAt: null,
    endsAt: null,
    active: true,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...row,
  });
}

function cand(
  promotion: PromotionV2,
  extra: Partial<Candidate> = {},
): Candidate {
  return {
    promotion,
    usage: { total: 0, perCustomer: 0, perCode: null },
    ...extra,
  };
}

function input(
  lines: EngineLine[],
  candidates: Candidate[],
  shipping = 5000,
  customer: EngineInput["customer"] = {
    email: "a@example.com",
    paidOrderCount: null,
  },
): EngineInput {
  return {
    lines,
    shipping: { satang: shipping, country: "TH" },
    customer,
    candidates,
    now: NOW,
  };
}

describe("normalizeV1", () => {
  it("maps the three v1 kinds", () => {
    expect(v1({ id: "p", kind: "percent", valuePercent: 10.5 })).toMatchObject({
      type: "amount_off_order",
      class: "order",
      value: {
        kind: "percent",
        percent: 10.5,
        fixedSatang: null,
        maxDiscountSatang: null,
      },
      combinesWith: null,
      engineVersion: 1,
    });
    expect(
      v1({ id: "f", kind: "fixed_satang", valueSatang: 5000 }),
    ).toMatchObject({
      type: "amount_off_order",
      class: "order",
      value: { kind: "fixed", fixedSatang: 5000 },
    });
    expect(v1({ id: "s", kind: "free_shipping" })).toMatchObject({
      type: "free_shipping",
      class: "shipping",
      value: null,
    });
  });
});

describe("amount off the order (v1 kinds)", () => {
  it("10% of 2 × 450.00 + 1,290.00 = 219.00, split by largest remainder", () => {
    const r = evaluatePromotions(
      input(
        [line("a", 45000, 2), line("b", 129000)],
        [cand(v1({ id: "x", kind: "percent", valuePercent: 10 }))],
      ),
    );
    expect(r.discountSatang).toBe(21900);
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "a", satang: 9000 },
      { lineId: "b", satang: 12900 },
    ]);
  });

  it("three equal 33.33 lines with 10% off sum exactly (1,000 satang → 333/333/334 by id)", () => {
    const r = evaluatePromotions(
      input(
        [line("c", 3333), line("a", 3333), line("b", 3334)],
        [cand(v1({ id: "x", kind: "percent", valuePercent: 10 }))],
      ),
    );
    expect(r.discountSatang).toBe(1000);
    const sum = r.applied[0].lineAllocations.reduce((s, a) => s + a.satang, 0);
    expect(sum).toBe(1000);
  });

  it("fixed is clamped to the goods subtotal; a 150% percent too", () => {
    const fixed = evaluatePromotions(
      input(
        [line("a", 3000)],
        [cand(v1({ id: "f", kind: "fixed_satang", valueSatang: 5000 }))],
      ),
    );
    expect(fixed.discountSatang).toBe(3000);
    const pct = evaluatePromotions(
      input(
        [line("a", 3000)],
        [cand(v1({ id: "p", kind: "percent", valuePercent: 150 }))],
      ),
    );
    expect(pct.discountSatang).toBe(3000);
  });

  it("gift lines are outside the base and get nothing", () => {
    const r = evaluatePromotions(
      input(
        [line("a", 10000), line("g", 35000, 1, { isGift: true })],
        [cand(v1({ id: "p", kind: "percent", valuePercent: 10 }))],
      ),
    );
    expect(r.discountSatang).toBe(1000);
    expect(r.applied[0].lineAllocations).toEqual([
      { lineId: "a", satang: 1000 },
      { lineId: "g", satang: 0 },
    ]);
  });

  it("free shipping takes the shipping and allocates nothing to goods", () => {
    const r = evaluatePromotions(
      input(
        [line("a", 10000)],
        [cand(v1({ id: "s", kind: "free_shipping" }))],
        4000,
      ),
    );
    expect(r).toMatchObject({
      discountSatang: 4000,
      shippingDiscountSatang: 4000,
    });
    expect(r.applied[0].lineAllocations).toEqual([{ lineId: "a", satang: 0 }]);
  });
});

describe("gate", () => {
  const cart = [line("a", 10000)];
  const reason = (c: Candidate, i: Partial<EngineInput> = {}) =>
    gateCandidate(c, { ...input(cart, [c]), ...i });

  it("checks in v1 order: active, window, minimum, total cap, per-customer cap", () => {
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            active: false,
            endsAt: "2000-01-01T00:00:00Z",
          }),
        ),
      ),
    ).toBe("INACTIVE");
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            startsAt: "2027-01-10T10:00:00.001Z",
          }),
        ),
      ),
    ).toBe("NOT_STARTED");
    expect(
      reason(
        cand(v1({ id: "x", kind: "percent", valuePercent: 1, startsAt: NOW })),
      ),
    ).toBeNull();
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            endsAt: "2027-01-10T09:59:59.999Z",
          }),
        ),
      ),
    ).toBe("EXPIRED");
    expect(
      reason(
        cand(v1({ id: "x", kind: "percent", valuePercent: 1, endsAt: NOW })),
      ),
    ).toBeNull();
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            minOrderSatang: 10001,
            maxRedemptions: 0,
          }),
        ),
      ),
    ).toBe("SUBTOTAL_TOO_LOW");
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            minOrderSatang: 10000,
          }),
        ),
      ),
    ).toBeNull();
    expect(
      reason(
        cand(
          v1({
            id: "x",
            kind: "percent",
            valuePercent: 1,
            maxRedemptions: 3,
            maxPerCustomer: 1,
          }),
          { usage: { total: 3, perCustomer: 1, perCode: null } },
        ),
      ),
    ).toBe("MAX_REDEMPTIONS_HIT");
    expect(
      reason(
        cand(
          v1({ id: "x", kind: "percent", valuePercent: 1, maxPerCustomer: 1 }),
          { usage: { total: 3, perCustomer: 1, perCode: null } },
        ),
      ),
    ).toBe("MAX_PER_CUSTOMER_HIT");
    // No identity to key on: the per-customer cap can't be checked yet.
    expect(
      reason(
        cand(
          v1({ id: "x", kind: "percent", valuePercent: 1, maxPerCustomer: 1 }),
          { usage: { total: 3, perCustomer: null, perCode: null } },
        ),
      ),
    ).toBeNull();
  });

  it("redeem code: status, expiry boundary, binding, per-code uses", () => {
    const rc = (over: Partial<RedeemCodeRef>): RedeemCodeRef => ({
      id: "rc1",
      code: "NY-1",
      status: "active",
      maxUses: null,
      expiresAt: null,
      customerId: null,
      customerEmail: null,
      customerPhone: null,
      ...over,
    });
    const p = v1({ id: "x", kind: "percent", valuePercent: 1 });
    expect(reason(cand(p, { redeemCode: rc({ status: "disabled" }) }))).toBe(
      "NOT_FOUND",
    );
    expect(reason(cand(p, { redeemCode: rc({ expiresAt: NOW }) }))).toBe(
      "CODE_EXPIRED",
    );
    expect(
      reason(
        cand(p, { redeemCode: rc({ expiresAt: "2027-01-10T10:00:00.001Z" }) }),
      ),
    ).toBeNull();
    expect(
      reason(cand(p, { redeemCode: rc({ customerEmail: "b@example.com" }) })),
    ).toBe("NOT_YOUR_CODE");
    expect(
      reason(cand(p, { redeemCode: rc({ customerEmail: "a@example.com" }) })),
    ).toBeNull();
    expect(
      reason(cand(p, { redeemCode: rc({ customerPhone: "+66812345678" }) }), {
        customer: { phone: "+66812345678", paidOrderCount: null },
      }),
    ).toBeNull();
    // No identity yet: provisional, checked again at checkout start.
    expect(
      reason(cand(p, { redeemCode: rc({ customerEmail: "b@example.com" }) }), {
        customer: { paidOrderCount: null },
      }),
    ).toBeNull();
    expect(
      reason(
        cand(p, {
          redeemCode: rc({ maxUses: 1 }),
          usage: { total: 0, perCustomer: 0, perCode: 1 },
        }),
      ),
    ).toBe("MAX_REDEMPTIONS_HIT");
  });
});

describe("selection: best of one for v1 rows", () => {
  const cart = [line("a", 100000)];
  const auto = (
    id: string,
    pct: number,
    createdAt = "2026-01-01T00:00:00.000Z",
  ) =>
    cand(
      v1({
        id,
        kind: "percent",
        valuePercent: pct,
        method: "automatic",
        createdAt,
      }),
    );
  const code = (id: string, pct: number) =>
    cand(v1({ id, kind: "percent", valuePercent: pct }));

  it("the larger benefit wins, either way round", () => {
    const r1 = evaluatePromotions(input(cart, [code("c", 20), auto("a", 10)]));
    expect(r1.applied.map((a) => a.discountId)).toEqual(["c"]);
    const r2 = evaluatePromotions(input(cart, [code("c", 10), auto("a", 20)]));
    expect(r2.applied.map((a) => a.discountId)).toEqual(["a"]);
    expect(r2.rejected).toEqual([
      { discountId: "c", reason: "BETTER_DISCOUNT_APPLIED" },
    ]);
  });

  it("a tie goes to the typed code, then earlier created_at, then id", () => {
    expect(
      evaluatePromotions(input(cart, [auto("a", 15), code("c", 15)])).applied[0]
        .discountId,
    ).toBe("c");
    expect(
      evaluatePromotions(
        input(cart, [
          auto("b", 15, "2026-01-01T00:00:00.000Z"),
          auto("a", 15, "2026-02-01T00:00:00.000Z"),
        ]),
      ).applied[0].discountId,
    ).toBe("b");
    expect(
      evaluatePromotions(input(cart, [auto("b", 15), auto("a", 15)])).applied[0]
        .discountId,
    ).toBe("a");
  });

  it("free shipping competes on its shipping value", () => {
    const ship = cand(
      v1({ id: "s", kind: "free_shipping", method: "automatic" }),
    );
    expect(
      evaluatePromotions(input(cart, [ship, code("c", 1)], 5000)).applied[0]
        .discountId,
    ).toBe("s");
    expect(
      evaluatePromotions(input(cart, [ship, code("c", 10)], 5000)).applied[0]
        .discountId,
    ).toBe("c");
  });

  it("reports why each candidate was refused", () => {
    const r = evaluatePromotions(
      input(cart, [
        cand(v1({ id: "z", kind: "percent", valuePercent: 5, active: false })),
        cand({
          ...v1({ id: "y", kind: "percent", valuePercent: 5 }),
          type: "buy_x_get_y",
          class: "product",
        }),
      ]),
    );
    expect(r.applied).toEqual([]);
    expect(r.rejected).toEqual([
      { discountId: "y", reason: "UNSUPPORTED" },
      { discountId: "z", reason: "INACTIVE" },
    ]);
  });
});

describe("computeTotals with lineDiscounts", () => {
  const tax = { enabled: true, ratePct: 7, pricesIncludeTax: true };
  const lines = [
    { id: "a", amountSatang: 90000 },
    { id: "b", amountSatang: 129000 },
  ];

  it("gives the same totals as the v1 path for the same discount", () => {
    const v1Totals = computeTotals({
      lines,
      shippingSatang: 5000,
      discountSatang: 21900,
      tax,
    });
    const engine = computeTotals({
      lines,
      shippingSatang: 5000,
      discountSatang: 21900,
      lineDiscounts: [
        { id: "b", discountAllocatedSatang: 12900 },
        { id: "a", discountAllocatedSatang: 9000 },
      ],
      tax,
    });
    expect(engine).toEqual(v1Totals);
  });

  it("free shipping: nothing on goods, the tax base still drops", () => {
    const v1Totals = computeTotals({
      lines,
      shippingSatang: 5000,
      discountSatang: 5000,
      discountIsFreeShipping: true,
      tax,
    });
    const engine = computeTotals({
      lines,
      shippingSatang: 5000,
      discountSatang: 5000,
      lineDiscounts: [],
      shippingDiscountSatang: 5000,
      tax,
    });
    expect(engine).toEqual(v1Totals);
  });

  it("refuses allocations that don't add up or don't fit", () => {
    const base = { lines, shippingSatang: 5000, tax };
    expect(() =>
      computeTotals({
        ...base,
        discountSatang: 100,
        lineDiscounts: [{ id: "zz", discountAllocatedSatang: 100 }],
      }),
    ).toThrow(/unknown line/);
    expect(() =>
      computeTotals({
        ...base,
        discountSatang: 100,
        lineDiscounts: [{ id: "a", discountAllocatedSatang: 99 }],
      }),
    ).toThrow(/≠/);
    expect(() =>
      computeTotals({
        ...base,
        discountSatang: 90001,
        lineDiscounts: [{ id: "a", discountAllocatedSatang: 90001 }],
      }),
    ).toThrow(/outside/);
    expect(() =>
      computeTotals({
        ...base,
        discountSatang: 6000,
        lineDiscounts: [],
        shippingDiscountSatang: 6000,
      }),
    ).toThrow(/shippingDiscountSatang/);
  });
});

// ─── Properties ─────────────────────────────────────────────

const linesArb = fc
  .uniqueArray(
    fc.record({
      id: fc.stringMatching(/^[a-z0-9]{1,6}$/),
      unit: fc.integer({ min: 0, max: 300_000 }),
      qty: fc.integer({ min: 1, max: 6 }),
      gift: fc.boolean(),
    }),
    { minLength: 1, maxLength: 8, selector: (l) => l.id },
  )
  .map((ls) => ls.map((l) => line(l.id, l.unit, l.qty, { isGift: l.gift })));

const promotionArb = fc
  .record({
    id: fc.stringMatching(/^[a-z]{1,4}[0-9]{0,2}$/),
    kind: fc.constantFrom(
      "percent",
      "fixed_satang",
      "free_shipping",
    ) as fc.Arbitrary<V1DiscountRow["kind"]>,
    pct: fc.integer({ min: 0, max: 15000 }).map((n) => n / 100),
    fixed: fc.integer({ min: 0, max: 500_000 }),
    method: fc.constantFrom("code", "automatic") as fc.Arbitrary<
      "code" | "automatic"
    >,
    min: fc.option(fc.integer({ min: 0, max: 500_000 }), { nil: null }),
    day: fc.integer({ min: 1, max: 28 }),
  })
  .map((p) =>
    v1({
      id: p.id,
      kind: p.kind,
      valuePercent: p.pct,
      valueSatang: p.fixed,
      method: p.method,
      minOrderSatang: p.min,
      createdAt: `2026-01-${String(p.day).padStart(2, "0")}T00:00:00.000Z`,
    }),
  );

const inputArb = fc
  .record({
    lines: linesArb,
    shipping: fc.integer({ min: 0, max: 20_000 }),
    promotions: fc.uniqueArray(promotionArb, {
      maxLength: 5,
      selector: (p) => p.id,
    }),
  })
  .map(({ lines, shipping, promotions }) =>
    input(
      lines,
      promotions.map((p) => cand(p)),
      shipping,
    ),
  );

/** Order-free view of a result, for comparing permutations. */
function canonical(r: EngineResult) {
  return {
    applied: r.applied.map((a) => ({
      ...a,
      lineAllocations: [...a.lineAllocations].sort((x, y) =>
        x.lineId < y.lineId ? -1 : 1,
      ),
    })),
    rejected: r.rejected,
    discountSatang: r.discountSatang,
    shippingDiscountSatang: r.shippingDiscountSatang,
  };
}

describe("properties", () => {
  it("conservation: each discount's allocations + shipping part = its amount; totals add up", () => {
    fc.assert(
      fc.property(inputArb, (inp) => {
        const r = evaluatePromotions(inp);
        let goods = 0;
        for (const a of r.applied) {
          const s = a.lineAllocations.reduce((t, la) => t + la.satang, 0);
          expect(s + a.shippingSatang).toBe(a.amountSatang);
          goods += s;
        }
        expect(r.discountSatang).toBe(goods + r.shippingDiscountSatang);
        expect(r.discountSatang).toBe(
          r.applied.reduce((t, a) => t + a.amountSatang, 0),
        );
      }),
      { numRuns: 300 },
    );
  });

  it("no line goes negative or below zero net; gift lines get nothing from order discounts", () => {
    fc.assert(
      fc.property(inputArb, (inp) => {
        const r = evaluatePromotions(inp);
        const byId = new Map(inp.lines.map((l) => [l.id, l]));
        const perLine = lineDiscountsOf(
          r,
          inp.lines.map((l) => l.id),
        );
        for (const { id, discountAllocatedSatang } of perLine) {
          const l = byId.get(id)!;
          expect(discountAllocatedSatang).toBeGreaterThanOrEqual(0);
          expect(discountAllocatedSatang).toBeLessThanOrEqual(
            l.unitPriceSatang * l.quantity,
          );
          if (l.isGift) expect(discountAllocatedSatang).toBe(0);
        }
        expect(r.shippingDiscountSatang).toBeLessThanOrEqual(
          inp.shipping?.satang ?? 0,
        );
      }),
      { numRuns: 300 },
    );
  });

  it("computeTotals accepts the engine's allocations and its invariant holds", () => {
    fc.assert(
      fc.property(inputArb, fc.boolean(), (inp, inclusive) => {
        const r = evaluatePromotions(inp);
        const lines = inp.lines.map((l) => ({
          id: l.id,
          amountSatang: l.unitPriceSatang * l.quantity,
        }));
        const t = computeTotals({
          lines,
          shippingSatang: inp.shipping?.satang ?? 0,
          discountSatang: r.discountSatang,
          lineDiscounts: lineDiscountsOf(
            r,
            lines.map((l) => l.id),
          ),
          shippingDiscountSatang: r.shippingDiscountSatang,
          tax: { enabled: true, ratePct: 7, pricesIncludeTax: inclusive },
        });
        expect(
          t.subtotalSatang + t.shippingSatang + t.taxSatang - t.discountSatang,
        ).toBe(t.totalSatang);
        expect(t.discountSatang).toBe(r.discountSatang);
        expect(
          t.allocations.reduce((s, a) => s + a.discountAllocatedSatang, 0),
        ).toBe(r.discountSatang - r.shippingDiscountSatang);
      }),
      { numRuns: 300 },
    );
  });

  it("order independence: shuffling lines and candidates changes nothing", () => {
    fc.assert(
      fc.property(
        inputArb.chain((inp) =>
          fc.tuple(
            fc.constant(inp),
            fc.shuffledSubarray(inp.lines, {
              minLength: inp.lines.length,
              maxLength: inp.lines.length,
            }),
            fc.shuffledSubarray(inp.candidates, {
              minLength: inp.candidates.length,
              maxLength: inp.candidates.length,
            }),
          ),
        ),
        ([inp, lines, candidates]) => {
          const a = evaluatePromotions(inp);
          const b = evaluatePromotions({ ...inp, lines, candidates });
          expect(canonical(b)).toEqual(canonical(a));
        },
      ),
      { numRuns: 300 },
    );
  });

  it("is pure: the same input gives the same result and is not mutated", () => {
    fc.assert(
      fc.property(inputArb, (inp) => {
        const before = structuredClone(inp);
        const a = evaluatePromotions(inp);
        expect(inp).toEqual(before);
        expect(evaluatePromotions(inp)).toEqual(a);
      }),
      { numRuns: 100 },
    );
  });
});
