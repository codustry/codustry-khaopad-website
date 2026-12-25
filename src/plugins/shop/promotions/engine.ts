/**
 * Promotions v2 engine: pure evaluation of every candidate discount
 * against a cart.
 *
 * Stages, in fixed order: 0 gate → 2 product class → 3 order class →
 * 4 shipping class, then selection. This first version runs the stages
 * for the v1 kinds (amount off the order, free shipping) and selects the
 * best one; other types are reported as UNSUPPORTED until their stage
 * lands. It is not wired into checkout yet: `engine-parity` tests prove
 * it gives the same discount, amount and allocations as
 * discount-service + computeTotals for every v1 row.
 */
import { applyAmountOffOrder } from "./apply-order";
import { applyFreeShipping } from "./apply-shipping";
import { gateCandidate } from "./eligibility";
import { selectBest, type Evaluated } from "./select";
import type {
  AppliedDiscount,
  Candidate,
  EngineInput,
  EngineResult,
  RejectedDiscount,
} from "./types";

function evaluateCandidate(
  candidate: Candidate,
  input: EngineInput,
): AppliedDiscount | null {
  const p = candidate.promotion;
  const common = {
    discountId: p.id,
    ...(candidate.redeemCode ? { redeemCodeId: candidate.redeemCode.id } : {}),
    code: candidate.redeemCode?.code ?? p.code,
    method: p.method,
    type: p.type,
    class: p.class,
  };
  switch (p.type) {
    case "amount_off_order": {
      if (!p.value) return null;
      const r = applyAmountOffOrder(p.value, input.lines);
      return {
        ...common,
        amountSatang: r.amountSatang,
        lineAllocations: r.lineAllocations,
        shippingSatang: 0,
      };
    }
    case "free_shipping": {
      const r = applyFreeShipping(input);
      return {
        ...common,
        amountSatang: r.shippingSatang,
        lineAllocations: r.lineAllocations,
        shippingSatang: r.shippingSatang,
      };
    }
    default:
      return null;
  }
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
  const evaluated: Evaluated[] = [];
  const reject = (c: Candidate, reason: RejectedDiscount["reason"]) =>
    rejected.push({
      discountId: c.promotion.id,
      ...(c.redeemCode ? { code: c.redeemCode.code } : {}),
      reason,
    });

  for (const candidate of input.candidates) {
    const reason = gateCandidate(candidate, input);
    if (reason) {
      reject(candidate, reason);
      continue;
    }
    const applied = evaluateCandidate(candidate, input);
    if (!applied) {
      reject(candidate, "UNSUPPORTED");
      continue;
    }
    evaluated.push({ candidate, applied });
  }

  const { winner, losers } = selectBest(evaluated);
  for (const l of losers) {
    if (l.applied.method === "code") {
      reject(
        l.candidate,
        l.candidate.promotion.combinesWith
          ? "NOT_COMBINABLE"
          : "BETTER_DISCOUNT_APPLIED",
      );
    }
  }
  rejected.sort((a, b) =>
    a.discountId < b.discountId ? -1 : a.discountId > b.discountId ? 1 : 0,
  );

  const applied = winner ? [winner.applied] : [];
  const shippingDiscountSatang = applied.reduce(
    (s, a) => s + a.shippingSatang,
    0,
  );
  return {
    applied,
    giftsToAdd: [],
    giftsToRemove: [],
    rejected,
    discountSatang: applied.reduce((s, a) => s + a.amountSatang, 0),
    shippingDiscountSatang,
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
