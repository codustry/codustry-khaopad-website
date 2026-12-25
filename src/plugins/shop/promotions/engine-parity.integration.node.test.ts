/**
 * Golden parity: for v1 discounts, the pure engine must give exactly
 * what checkout does today.
 *
 * "Today" is the real path checkout/start runs, against real SQLite
 * with the real migrations: validateDiscount (typed code) +
 * evaluateAutomaticDiscounts + chooseBestDiscount, then computeTotals
 * with `discountSatang` / `discountIsFreeShipping` (which allocates with
 * allocateDiscount). The engine gets the same rows normalised by
 * normalizeV1 plus their usage counts, and its result goes through
 * computeTotals with `lineDiscounts`.
 *
 * Compared for every case: the winning discount, its amount, whether it
 * pays for shipping, every per-line allocation and the whole totals
 * object (subtotal, discount, VAT, total), and, for a refused typed
 * code, the reason.
 */
import * as fc from "fast-check";
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/d1";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import {
  chooseBestDiscount,
  createDiscount,
  evaluateAutomaticDiscounts,
  validateDiscount,
} from "../discount-service";
import { shopDiscountCodes } from "../schema-discount";
import { computeTotals, type TaxConfig } from "../totals";
import { evaluatePromotions, lineDiscountsOf } from "./engine";
import { normalizeV1 } from "./normalize";
import type { Candidate, EngineLine } from "./types";

let sqlite: Database.Database;
let d1: D1Database;

beforeAll(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
});

function reset() {
  sqlite.exec(
    `DELETE FROM shop_discount_redemptions; DELETE FROM shop_discount_codes;`,
  );
}

type Def = {
  code?: string;
  method?: "code" | "automatic";
  kind: "fixed_satang" | "percent" | "free_shipping";
  valueSatang?: number;
  valuePercent?: number;
  minOrderSatang?: number | null;
  maxRedemptions?: number | null;
  maxPerCustomer?: number | null;
  /** Days relative to now; negative = past. */
  startsInDays?: number;
  endsInDays?: number;
  active?: boolean;
  /** Existing uses by other customers / by this buyer. */
  usesByOthers?: number;
  usesByBuyer?: number;
};

const BUYER = "buyer@example.com";
const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

let orderSeq = 0;
async function seed(defs: Def[]) {
  for (const d of defs) {
    const id = await createDiscount(d1, {
      code: d.code,
      method: d.method ?? "code",
      kind: d.kind,
      valueSatang: d.valueSatang,
      valuePercent: d.valuePercent,
      minOrderSatang: d.minOrderSatang ?? null,
      maxRedemptions: d.maxRedemptions ?? null,
      maxPerCustomer: d.maxPerCustomer ?? null,
      startsAt: d.startsInDays === undefined ? null : day(d.startsInDays),
      endsAt: d.endsInDays === undefined ? null : day(d.endsInDays),
    });
    if (d.active === false) {
      sqlite
        .prepare(`UPDATE shop_discount_codes SET active = 0 WHERE id = ?`)
        .run(id);
    }
    const use = sqlite.prepare(
      `INSERT INTO shop_discount_redemptions
         (discount_id, order_id, user_email, amount_satang, redeemed_at, status)
       VALUES (?, ?, ?, 100, '2026-01-01T00:00:00Z', 'redeemed')`,
    );
    for (let i = 0; i < (d.usesByOthers ?? 0); i++)
      use.run(id, `o${++orderSeq}`, `other${i}@example.com`);
    for (let i = 0; i < (d.usesByBuyer ?? 0); i++)
      use.run(id, `o${++orderSeq}`, BUYER);
  }
}

type Cart = {
  lines: { id: string; unit: number; qty: number }[];
  shipping: number;
};

/** Today's checkout path. */
async function today(cart: Cart, typed: string | null, tax: TaxConfig) {
  const lines = cart.lines.map((l) => ({
    id: l.id,
    amountSatang: l.unit * l.qty,
  }));
  const ctx = {
    subtotalSatang: lines.reduce((s, l) => s + l.amountSatang, 0),
    shippingSatang: cart.shipping,
    userId: null,
    userEmail: BUYER,
  };
  const codeOutcome = typed
    ? await validateDiscount(d1, { code: typed, ...ctx })
    : null;
  const auto = await evaluateAutomaticDiscounts(d1, ctx);
  const chosen = chooseBestDiscount(codeOutcome, auto);
  const totals = computeTotals({
    lines,
    shippingSatang: cart.shipping,
    discountSatang: chosen?.amountSatang ?? 0,
    discountIsFreeShipping: chosen?.freeShipping ?? false,
    tax,
  });
  return { codeOutcome, chosen, totals };
}

/** The engine, fed the same rows and counts. */
async function engine(cart: Cart, typed: string | null, tax: TaxConfig) {
  const rows = await drizzle(d1).select().from(shopDiscountCodes).all();
  const usage = (id: string) => {
    const total = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM shop_discount_redemptions WHERE discount_id = ?`,
      )
      .get(id) as { n: number };
    const mine = sqlite
      .prepare(
        `SELECT COUNT(*) AS n FROM shop_discount_redemptions WHERE discount_id = ? AND user_email = ?`,
      )
      .get(id, BUYER) as { n: number };
    return { total: total.n, perCustomer: mine.n, perCode: null };
  };
  const canonical = typed?.trim().toUpperCase();
  const candidates: Candidate[] = rows
    .filter(
      (r) =>
        (r.method === "code" && r.code === canonical) ||
        (r.method === "automatic" && r.active),
    )
    .map((r) => ({ promotion: normalizeV1(r), usage: usage(r.id) }));
  const engineLines: EngineLine[] = cart.lines.map((l) => ({
    id: l.id,
    variantId: `v_${l.id}`,
    productId: `p_${l.id}`,
    sku: null,
    collectionIds: [],
    unitPriceSatang: l.unit,
    quantity: l.qty,
    onSale: false,
    isGift: false,
  }));
  const result = evaluatePromotions({
    lines: engineLines,
    shipping: { satang: cart.shipping, country: "TH" },
    customer: { email: BUYER, paidOrderCount: null },
    candidates,
    now: new Date().toISOString(),
  });
  const lines = cart.lines.map((l) => ({
    id: l.id,
    amountSatang: l.unit * l.qty,
  }));
  const totals = computeTotals({
    lines,
    shippingSatang: cart.shipping,
    discountSatang: result.discountSatang,
    lineDiscounts: lineDiscountsOf(
      result,
      lines.map((l) => l.id),
    ),
    shippingDiscountSatang: result.shippingDiscountSatang,
    tax,
  });
  return {
    result,
    totals,
    typedId: rows.find((r) => r.method === "code" && r.code === canonical)?.id,
  };
}

async function expectParity(cart: Cart, typed: string | null, tax: TaxConfig) {
  const t = await today(cart, typed, tax);
  const e = await engine(cart, typed, tax);
  const winner = e.result.applied[0] ?? null;
  expect(winner?.discountId ?? null, "winning discount").toBe(
    t.chosen?.discount.id ?? null,
  );
  expect(e.result.discountSatang, "amount").toBe(t.chosen?.amountSatang ?? 0);
  expect(winner?.class === "shipping", "pays for shipping").toBe(
    t.chosen?.freeShipping ?? false,
  );
  expect(e.totals, "totals and allocations").toEqual(t.totals);
  if (winner) expect(winner.code).toBe(t.chosen?.discount.code);
  if (t.codeOutcome && !t.codeOutcome.ok && e.typedId) {
    expect(
      e.result.rejected.find((r) => r.discountId === e.typedId)?.reason,
      "refusal reason",
    ).toBe(t.codeOutcome.reason);
  }
}

const TAXES: TaxConfig[] = [
  { enabled: true, ratePct: 7, pricesIncludeTax: true },
  { enabled: true, ratePct: 7, pricesIncludeTax: false },
  { enabled: false, ratePct: 0, pricesIncludeTax: true },
];

const CARTS: Record<string, Cart> = {
  "one line": { lines: [{ id: "a", unit: 45000, qty: 1 }], shipping: 5000 },
  "tee×2 + jacket": {
    lines: [
      { id: "l1", unit: 45000, qty: 2 },
      { id: "l2", unit: 129000, qty: 1 },
    ],
    shipping: 5000,
  },
  "three equal lines": {
    lines: [
      { id: "c", unit: 3333, qty: 1 },
      { id: "a", unit: 3333, qty: 1 },
      { id: "b", unit: 3333, qty: 1 },
    ],
    shipping: 0,
  },
  "odd satang, big quantity": {
    lines: [
      { id: "x", unit: 1, qty: 7 },
      { id: "y", unit: 99999, qty: 3 },
      { id: "z", unit: 12345, qty: 11 },
    ],
    shipping: 4321,
  },
  "free item": {
    lines: [
      { id: "f", unit: 0, qty: 1 },
      { id: "g", unit: 50000, qty: 1 },
    ],
    shipping: 0,
  },
};

const SCENARIOS: Record<string, { defs: Def[]; typed: string | null }> = {
  "percent code": {
    defs: [{ code: "P10", kind: "percent", valuePercent: 10 }],
    typed: "p10",
  },
  "fractional percent code": {
    defs: [{ code: "P105", kind: "percent", valuePercent: 10.5 }],
    typed: "P105",
  },
  "awkward percent": {
    defs: [{ code: "P3333", kind: "percent", valuePercent: 33.33 }],
    typed: "P3333",
  },
  "150% code clamps": {
    defs: [{ code: "OVER", kind: "percent", valuePercent: 150 }],
    typed: "OVER",
  },
  "fixed code": {
    defs: [{ code: "F50", kind: "fixed_satang", valueSatang: 5000 }],
    typed: "F50",
  },
  "fixed above subtotal": {
    defs: [{ code: "F9999", kind: "fixed_satang", valueSatang: 99_999_999 }],
    typed: "F9999",
  },
  "free shipping code": {
    defs: [{ code: "SHIP", kind: "free_shipping" }],
    typed: "SHIP",
  },
  "minimum not met": {
    defs: [
      {
        code: "MIN",
        kind: "percent",
        valuePercent: 10,
        minOrderSatang: 10_000_000,
      },
    ],
    typed: "MIN",
  },
  "minimum met exactly": {
    defs: [
      {
        code: "MINX",
        kind: "fixed_satang",
        valueSatang: 100,
        minOrderSatang: 9999,
      },
    ],
    typed: "MINX",
  },
  inactive: {
    defs: [{ code: "OFF", kind: "percent", valuePercent: 10, active: false }],
    typed: "OFF",
  },
  "not started": {
    defs: [
      { code: "SOON", kind: "percent", valuePercent: 10, startsInDays: 2 },
    ],
    typed: "SOON",
  },
  expired: {
    defs: [{ code: "OLD", kind: "percent", valuePercent: 10, endsInDays: -2 }],
    typed: "OLD",
  },
  "in window": {
    defs: [
      {
        code: "NOW",
        kind: "percent",
        valuePercent: 10,
        startsInDays: -1,
        endsInDays: 1,
      },
    ],
    typed: "NOW",
  },
  "total cap reached": {
    defs: [
      {
        code: "CAP",
        kind: "percent",
        valuePercent: 10,
        maxRedemptions: 2,
        usesByOthers: 2,
      },
    ],
    typed: "CAP",
  },
  "total cap not reached": {
    defs: [
      {
        code: "CAP2",
        kind: "percent",
        valuePercent: 10,
        maxRedemptions: 3,
        usesByOthers: 2,
      },
    ],
    typed: "CAP2",
  },
  "per-customer cap reached": {
    defs: [
      {
        code: "ONCE",
        kind: "percent",
        valuePercent: 10,
        maxPerCustomer: 1,
        usesByBuyer: 1,
        usesByOthers: 3,
      },
    ],
    typed: "ONCE",
  },
  "unknown code": {
    defs: [{ code: "REAL", kind: "percent", valuePercent: 10 }],
    typed: "NOPE",
  },
  "automatic only": {
    defs: [{ method: "automatic", kind: "percent", valuePercent: 5 }],
    typed: null,
  },
  "code beats automatic": {
    defs: [
      { code: "BIG", kind: "percent", valuePercent: 20 },
      { method: "automatic", kind: "percent", valuePercent: 10 },
    ],
    typed: "BIG",
  },
  "automatic beats code": {
    defs: [
      { code: "SMALL", kind: "percent", valuePercent: 5 },
      { method: "automatic", kind: "percent", valuePercent: 15 },
    ],
    typed: "SMALL",
  },
  "tie goes to the code": {
    defs: [
      { code: "TIE", kind: "percent", valuePercent: 15 },
      { method: "automatic", kind: "percent", valuePercent: 15 },
    ],
    typed: "TIE",
  },
  "free shipping automatic vs percent code": {
    defs: [
      { code: "PC", kind: "percent", valuePercent: 1 },
      { method: "automatic", kind: "free_shipping" },
    ],
    typed: "PC",
  },
  "several automatics, one capped": {
    defs: [
      {
        method: "automatic",
        kind: "percent",
        valuePercent: 30,
        maxRedemptions: 1,
        usesByOthers: 1,
      },
      { method: "automatic", kind: "fixed_satang", valueSatang: 2000 },
      { method: "automatic", kind: "percent", valuePercent: 3 },
      { method: "automatic", kind: "percent", valuePercent: 50, active: false },
    ],
    typed: null,
  },
  "invalid code falls back to automatic": {
    defs: [
      { code: "LATE", kind: "percent", valuePercent: 50, endsInDays: -1 },
      { method: "automatic", kind: "fixed_satang", valueSatang: 1500 },
    ],
    typed: "LATE",
  },
};

describe("golden parity: engine = discount-service + computeTotals (v1)", () => {
  beforeEach(reset);
  for (const [scenario, { defs, typed }] of Object.entries(SCENARIOS)) {
    it(scenario, async () => {
      await seed(defs);
      for (const [cartName, cart] of Object.entries(CARTS)) {
        for (const tax of TAXES) {
          await expect(
            expectParity(cart, typed, tax),
            `${cartName} / ${JSON.stringify(tax)}`,
          ).resolves.toBeUndefined();
        }
      }
    });
  }
});

describe("property parity: random v1 discounts and carts", () => {
  const defArb: fc.Arbitrary<Def> = fc.record({
    method: fc.constantFrom("code", "automatic") as fc.Arbitrary<
      "code" | "automatic"
    >,
    kind: fc.constantFrom(
      "fixed_satang",
      "percent",
      "free_shipping",
    ) as fc.Arbitrary<Def["kind"]>,
    valueSatang: fc.integer({ min: 0, max: 400_000 }),
    valuePercent: fc.integer({ min: 0, max: 12_000 }).map((n) => n / 100),
    minOrderSatang: fc.option(fc.integer({ min: 0, max: 400_000 }), {
      nil: null,
    }),
    maxRedemptions: fc.option(fc.integer({ min: 0, max: 3 }), { nil: null }),
    maxPerCustomer: fc.option(fc.integer({ min: 0, max: 2 }), { nil: null }),
    startsInDays: fc.option(fc.constantFrom(-3, 3), { nil: undefined }),
    endsInDays: fc.option(fc.constantFrom(-3, 3), { nil: undefined }),
    active: fc.boolean(),
    usesByOthers: fc.integer({ min: 0, max: 3 }),
    usesByBuyer: fc.integer({ min: 0, max: 2 }),
  });
  const cartArb: fc.Arbitrary<Cart> = fc.record({
    lines: fc.uniqueArray(
      fc.record({
        id: fc.stringMatching(/^[a-z0-9]{1,5}$/),
        unit: fc.integer({ min: 0, max: 250_000 }),
        qty: fc.integer({ min: 1, max: 5 }),
      }),
      { minLength: 1, maxLength: 6, selector: (l) => l.id },
    ),
    shipping: fc.integer({ min: 0, max: 15_000 }),
  });

  it("agrees on winner, amount, allocations and totals", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(defArb, { minLength: 1, maxLength: 4 }),
        cartArb,
        fc.constantFrom(...TAXES),
        fc.boolean(),
        async (defs, cart, tax, typeIt) => {
          reset();
          const named = defs.map((d, i) =>
            d.method === "code" ? { ...d, code: `C${i}X` } : d,
          );
          await seed(named);
          const firstCode = named.find((d) => d.code)?.code ?? null;
          await expectParity(cart, typeIt ? firstCode : null, tax);
        },
      ),
      { numRuns: 150 },
    );
  }, 60_000);
});
