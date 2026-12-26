/**
 * Stage 3: order class (`amount_off_order`, `spend_tiers` without
 * targets).
 *
 * The base is what is left of every non-gift line after the product
 * stage. A v1 percent is computed with the v1 formula,
 * `Math.round(base × p / 100)`, kept exactly so fractional percents
 * (10.5%) round as they always have; a v2 percent uses integer basis
 * points, half up. Then the cap; then the result is clamped to the base
 * and spread over the lines' remaining net by largest remainder, so no
 * line goes below zero.
 */
import { allocateDiscount } from "../totals";
import { valueAmount } from "./targets";
import type { EngineLine, LineAllocation, PromotionValue } from "./types";

export function orderDiscountAmount(
  value: PromotionValue,
  baseSatang: number,
): number {
  let amount: number;
  if (value.kind === "percent") {
    amount = Math.round((baseSatang * (value.percent ?? 0)) / 100);
    if (value.maxDiscountSatang != null)
      amount = Math.min(amount, value.maxDiscountSatang);
  } else {
    amount = value.fixedSatang ?? 0;
  }
  return Math.max(0, Math.min(amount, baseSatang));
}

/**
 * @param remaining per line id, what is left after earlier stages;
 *   defaults to the full net.
 */
export function applyAmountOffOrder(
  value: PromotionValue,
  lines: EngineLine[],
  opts: { remaining?: ReadonlyMap<string, number>; v2?: boolean } = {},
): { amountSatang: number; lineAllocations: LineAllocation[] } {
  const left = (l: EngineLine) =>
    opts.remaining?.get(l.id) ?? l.unitPriceSatang * l.quantity;
  const eligible = lines.filter((l) => !l.isGift);
  const base = eligible.reduce((s, l) => s + left(l), 0);
  const amountSatang = opts.v2
    ? valueAmount({ ...value, appliesOnEachItem: false }, base)
    : orderDiscountAmount(value, base);
  const shares = new Map(
    allocateDiscount(
      eligible.map((l) => ({ id: l.id, amountSatang: left(l) })),
      amountSatang,
    ).map((a) => [a.id, a.discountAllocatedSatang]),
  );
  return {
    amountSatang,
    lineAllocations: lines.map((l) => ({
      lineId: l.id,
      satang: shares.get(l.id) ?? 0,
    })),
  };
}
