/**
 * Stage 3: order class (`amount_off_order`).
 *
 * The base is the net of the eligible lines (every non-gift line). A
 * percent is computed with the v1 formula, `Math.round(base × p / 100)`,
 * kept exactly so fractional percents (10.5%) round as they always have;
 * then the cap; then the result is clamped to the base and spread over
 * the lines by largest remainder.
 */
import { allocateAcross } from "./allocate";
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

export function applyAmountOffOrder(
  value: PromotionValue,
  lines: EngineLine[],
): { amountSatang: number; lineAllocations: LineAllocation[] } {
  const eligible = lines.filter((l) => !l.isGift);
  const base = eligible.reduce((s, l) => s + l.unitPriceSatang * l.quantity, 0);
  const amountSatang = orderDiscountAmount(value, base);
  return {
    amountSatang,
    lineAllocations: allocateAcross(
      lines,
      new Set(eligible.map((l) => l.id)),
      amountSatang,
    ),
  };
}
