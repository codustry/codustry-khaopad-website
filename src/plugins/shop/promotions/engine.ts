/**
 * Promotions v2 engine: pure evaluation of every candidate discount
 * against a cart.
 *
 * Stages, in fixed order: 0 gate → 2 product class → 3 order class →
 * 4 shipping class, then selection of the best compatible set
 * (`select.ts`). Sale prices are already in the lines (stage 1, the
 * catalogue).
 *
 * Gifts: a gift promotion whose gift line is already in the cart takes
 * that line's full net (it nets to ฿0 and still holds stock). One whose
 * gift line isn't there yet is reported in `giftsToAdd`, counted in the
 * selection at the gift's list value; the caller adds the line and
 * evaluates again. Gift lines whose promotion no longer applies are in
 * `giftsToRemove`.
 *
 * v1 rows (normalised, `combinesWith: null`) only ever apply alone, with
 * the v1 formulas: `engine-parity` tests prove the same discount, amount
 * and allocations as discount-service + computeTotals.
 */
import { applyAmountOffOrder } from "./apply-order";
import {
  applyAmountOffProducts,
  applyBuyXGetY,
  pickTier,
} from "./apply-product";
import { gateCandidate, goodsSubtotal } from "./eligibility";
import { compareOutcomes, selectBestSet, type Outcome } from "./select";
import { lineMatches } from "./targets";
import type {
  AppliedDiscount,
  Candidate,
  DiscountClass,
  DiscountRejectReason,
  EngineInput,
  EngineLine,
  EngineResult,
  GiftToAdd,
  LineAllocation,
  RejectedDiscount,
} from "./types";

const CLASS_ORDER: Record<DiscountClass, number> = {
  product: 0,
  order: 1,
  shipping: 2,
};

type Ctx = {
  lines: EngineLine[];
  claimed: Set<string>;
  remaining: Map<string, number>;
  shippingLeft: number;
};

type MemberResult =
  | {
      ok: true;
      amountSatang: number;
      lineAllocations: LineAllocation[];
      shippingSatang: number;
      gift?: GiftToAdd;
    }
  | { ok: false; reason: DiscountRejectReason };

const units = (lines: EngineLine[]) =>
  lines.reduce((s, l) => (l.isGift ? s : s + l.quantity), 0);

function zero(lines: EngineLine[]): LineAllocation[] {
  return lines.map((l) => ({ lineId: l.id, satang: 0 }));
}

function buysMet(
  buys: NonNullable<NonNullable<Candidate["promotion"]["conditions"]>["buys"]>,
  lines: EngineLine[],
): boolean {
  const matching = lines.filter((l) => lineMatches(buys.items, l));
  const qty = matching.reduce((s, l) => s + l.quantity, 0);
  const amount = matching.reduce(
    (s, l) => s + l.unitPriceSatang * l.quantity,
    0,
  );
  if (buys.quantity != null && qty < buys.quantity) return false;
  if (buys.amountSatang != null && amount < buys.amountSatang) return false;
  return qty > 0;
}

function evaluateMember(
  c: Candidate,
  ctx: Ctx,
  input: EngineInput,
): MemberResult {
  const p = c.promotion;
  const v2 = p.engineVersion === 2;
  const minQty = p.conditions?.minQuantity ?? null;
  const fail = (reason: DiscountRejectReason): MemberResult => ({
    ok: false,
    reason,
  });
  const take = (r: {
    amountSatang: number;
    lineAllocations: LineAllocation[];
  }) => {
    for (const a of r.lineAllocations) {
      if (a.satang <= 0) continue;
      ctx.remaining.set(
        a.lineId,
        (ctx.remaining.get(a.lineId) ?? 0) - a.satang,
      );
    }
    return { ok: true as const, ...r, shippingSatang: 0 };
  };
  const claim = (r: { lineAllocations: LineAllocation[] }) => {
    for (const a of r.lineAllocations)
      if (a.satang > 0) ctx.claimed.add(a.lineId);
  };

  switch (p.type) {
    case "amount_off_products": {
      if (!p.value) return fail("UNSUPPORTED");
      const r = applyAmountOffProducts(
        p.value,
        p.targets,
        p.conditions,
        ctx.lines,
        ctx.claimed,
      );
      if (!r) return fail("CONDITIONS_NOT_MET");
      claim(r);
      return take(r);
    }
    case "buy_x_get_y": {
      const buys = p.conditions?.buys;
      if (!buys || !p.bxgy) return fail("UNSUPPORTED");
      const r = applyBuyXGetY(
        buys,
        p.bxgy,
        p.usesPerOrderLimit,
        ctx.lines,
        ctx.claimed,
      );
      if (!r) return fail("CONDITIONS_NOT_MET");
      claim(r);
      return take(r);
    }
    case "spend_tiers": {
      const tiers = p.conditions?.tiers;
      if (!tiers?.length) return fail("UNSUPPORTED");
      const value = pickTier(tiers, goodsSubtotal(input), units(ctx.lines));
      if (!value) return fail("CONDITIONS_NOT_MET");
      if (p.class === "product") {
        const r = applyAmountOffProducts(
          value,
          p.targets,
          null,
          ctx.lines,
          ctx.claimed,
        );
        if (!r) return fail("CONDITIONS_NOT_MET");
        claim(r);
        return take(r);
      }
      return take(
        applyAmountOffOrder(value, ctx.lines, {
          remaining: ctx.remaining,
          v2: true,
        }),
      );
    }
    case "gift_with_purchase":
    case "free_gift": {
      const buys = p.conditions?.buys;
      if (buys && !buysMet(buys, ctx.lines)) return fail("CONDITIONS_NOT_MET");
      if (minQty != null && units(ctx.lines) < minQty)
        return fail("CONDITIONS_NOT_MET");
      const giftLines = ctx.lines.filter(
        (l) => l.isGift && l.giftDiscountId === p.id,
      );
      if (giftLines.length > 0) {
        // Free units are capped at the reward's quantity: a gift line the
        // shopper (or a stale reconcile) raised above it pays for the rest.
        let freeUnits = Math.max(0, p.gift?.quantity ?? 1);
        const free = new Map<string, number>();
        for (const g of giftLines) {
          const n = Math.min(g.quantity, freeUnits);
          freeUnits -= n;
          free.set(g.id, n);
        }
        const lineAllocations = ctx.lines.map((l) => ({
          lineId: l.id,
          satang: l.unitPriceSatang * (free.get(l.id) ?? 0),
        }));
        for (const g of giftLines)
          ctx.remaining.set(
            g.id,
            g.unitPriceSatang * (g.quantity - (free.get(g.id) ?? 0)),
          );
        return {
          ok: true,
          amountSatang: lineAllocations.reduce((s, a) => s + a.satang, 0),
          lineAllocations,
          shippingSatang: 0,
        };
      }
      if (input.declinedGifts?.includes(p.id))
        return fail("CONDITIONS_NOT_MET");
      const g = p.gift;
      if (!g || !g.variantId) return fail("UNSUPPORTED");
      if (!g.inStock) return fail("GIFT_OUT_OF_STOCK");
      return {
        ok: true,
        amountSatang: 0,
        lineAllocations: zero(ctx.lines),
        shippingSatang: 0,
        gift: {
          discountId: p.id,
          variantId: g.variantId,
          quantity: g.quantity,
          unitPriceSatang: g.unitPriceSatang,
        },
      };
    }
    case "amount_off_order": {
      if (!p.value) return fail("UNSUPPORTED");
      if (v2 && minQty != null && units(ctx.lines) < minQty)
        return fail("CONDITIONS_NOT_MET");
      return take(
        applyAmountOffOrder(p.value, ctx.lines, {
          remaining: ctx.remaining,
          v2,
        }),
      );
    }
    case "free_shipping": {
      const s = Math.max(0, ctx.shippingLeft);
      ctx.shippingLeft = 0;
      return {
        ok: true,
        amountSatang: s,
        lineAllocations: zero(ctx.lines),
        shippingSatang: s,
      };
    }
    default:
      return fail("UNSUPPORTED");
  }
}

/** Run the stages for one set; the reason of the first member that fails. */
function evaluateSet(
  members: Candidate[],
  input: EngineInput,
  rank: ReadonlyMap<string, number>,
): Outcome | { failed: DiscountRejectReason } {
  const ordered = [...members].sort(
    (a, b) =>
      CLASS_ORDER[a.promotion.class] - CLASS_ORDER[b.promotion.class] ||
      (rank.get(a.promotion.id) ?? 0) - (rank.get(b.promotion.id) ?? 0),
  );
  const ctx: Ctx = {
    lines: input.lines,
    claimed: new Set(),
    remaining: new Map(
      input.lines.map((l) => [l.id, l.unitPriceSatang * l.quantity]),
    ),
    shippingLeft: input.shipping?.satang ?? 0,
  };
  const applied: AppliedDiscount[] = [];
  const gifts: GiftToAdd[] = [];
  let benefit = 0;
  for (const c of ordered) {
    const r = evaluateMember(c, ctx, input);
    if (!r.ok) return { failed: r.reason };
    const p = c.promotion;
    applied.push({
      discountId: p.id,
      ...(c.redeemCode ? { redeemCodeId: c.redeemCode.id } : {}),
      code: c.redeemCode?.code ?? p.code,
      method: p.method,
      type: p.type,
      class: p.class,
      amountSatang: r.amountSatang,
      lineAllocations: r.lineAllocations,
      shippingSatang: r.shippingSatang,
    });
    benefit += r.amountSatang;
    if (r.gift) {
      gifts.push(r.gift);
      benefit += r.gift.unitPriceSatang * r.gift.quantity;
    }
  }
  return { members: ordered, applied, gifts, benefit };
}

function assertInput(input: EngineInput) {
  for (const l of input.lines) {
    if (
      !Number.isSafeInteger(l.unitPriceSatang) ||
      l.unitPriceSatang < 0 ||
      !Number.isSafeInteger(l.quantity) ||
      l.quantity < 0
    ) {
      throw new Error(`Line ${l.id} has an invalid price or quantity`);
    }
  }
  const s = input.shipping?.satang ?? 0;
  if (!Number.isSafeInteger(s) || s < 0) {
    throw new Error(`Invalid shipping satang: ${s}`);
  }
}

export function evaluatePromotions(input: EngineInput): EngineResult {
  assertInput(input);
  const rejected: RejectedDiscount[] = [];
  const reject = (c: Candidate, reason: DiscountRejectReason) =>
    rejected.push({
      discountId: c.promotion.id,
      ...(c.redeemCode ? { code: c.redeemCode.code } : {}),
      reason,
    });

  // Gate, then each candidate alone.
  const singles: Outcome[] = [];
  const noRank = new Map<string, number>();
  for (const candidate of input.candidates) {
    const reason = gateCandidate(candidate, input);
    if (reason) {
      reject(candidate, reason);
      continue;
    }
    const alone = evaluateSet([candidate], input, noRank);
    if ("failed" in alone) {
      reject(candidate, alone.failed);
      continue;
    }
    singles.push(alone);
  }

  // Within a class, the stronger discount goes first.
  const rank = new Map<string, number>();
  const { winner } = selectBestSet(singles, (members) => {
    if (rank.size === 0) {
      [...singles]
        .sort(compareOutcomes)
        .forEach((o, i) => rank.set(o.members[0].promotion.id, i));
    }
    const o = evaluateSet(members, input, rank);
    return "failed" in o ? null : o;
  });

  const winners = new Set(winner?.members ?? []);
  for (const s of singles) {
    const c = s.members[0];
    if (winners.has(c) || c.promotion.method !== "code") continue;
    const clashes =
      c.promotion.combinesWith != null &&
      [...winners].some(
        (w) =>
          !w.promotion.combinesWith ||
          !w.promotion.combinesWith[c.promotion.class] ||
          !c.promotion.combinesWith![w.promotion.class] ||
          (w.promotion.class === "shipping" &&
            c.promotion.class === "shipping"),
      );
    reject(c, clashes ? "NOT_COMBINABLE" : "BETTER_DISCOUNT_APPLIED");
  }
  rejected.sort((a, b) =>
    a.discountId < b.discountId ? -1 : a.discountId > b.discountId ? 1 : 0,
  );

  const applied = winner?.applied ?? [];
  const appliedIds = new Set(applied.map((a) => a.discountId));
  const giftsToRemove = input.lines
    .filter(
      (l) =>
        l.isGift && (!l.giftDiscountId || !appliedIds.has(l.giftDiscountId)),
    )
    .map((l) => l.id);
  return {
    applied,
    giftsToAdd: winner?.gifts ?? [],
    giftsToRemove,
    rejected,
    discountSatang: applied.reduce((s, a) => s + a.amountSatang, 0),
    shippingDiscountSatang: applied.reduce((s, a) => s + a.shippingSatang, 0),
  };
}

/**
 * Per-line goods allocations of the whole result, in the shape
 * `computeTotals({ lineDiscounts })` takes.
 */
export function lineDiscountsOf(
  result: EngineResult,
  lineIds: string[],
): { id: string; discountAllocatedSatang: number }[] {
  const sums = new Map<string, number>(lineIds.map((id) => [id, 0]));
  for (const a of result.applied) {
    for (const la of a.lineAllocations) {
      sums.set(la.lineId, (sums.get(la.lineId) ?? 0) + la.satang);
    }
  }
  return lineIds.map((id) => ({
    id,
    discountAllocatedSatang: sums.get(id) ?? 0,
  }));
}
