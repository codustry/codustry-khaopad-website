/**
 * Target matching and the shared money helpers of the v2 stages.
 *
 * A line matches a target set when it is not a gift line, not excluded
 * (by variant id or SKU, or by `excludeOnSale`), and is in scope:
 * `all`, its product, its variant (id or SKU) or one of its collections.
 */
import { roundHalfUpRatio } from "../totals";
import type { EngineLine, PromotionValue, TargetSet } from "./types";

export function lineMatches(
  target: TargetSet | null | undefined,
  line: EngineLine,
): boolean {
  if (line.isGift) return false;
  if (!target) return true;
  if (target.excludeOnSale && line.onSale) return false;
  if (target.excludeVariantIds.includes(line.variantId)) return false;
  if (line.sku && target.excludeVariantSkus.includes(line.sku)) return false;
  switch (target.scope) {
    case "all":
      return true;
    case "products":
      return target.productIds.includes(line.productId);
    case "variants":
      return (
        target.variantIds.includes(line.variantId) ||
        (line.sku != null && target.variantSkus.includes(line.sku))
      );
    case "collections":
      return line.collectionIds.some((c) => target.collectionIds.includes(c));
  }
}

/** Percent (2 decimals) → basis points, integer. 12.5 → 1250. */
export function percentBps(percent: number): number {
  return Math.max(0, Math.min(10_000, Math.round(percent * 100)));
}

/** v2 percent of an amount: integer math, half up. */
export function percentOf(amount: number, percent: number): number {
  return roundHalfUpRatio(amount * percentBps(percent), 10_000);
}

/**
 * The amount a v2 `value` takes off `base` (already the entitled net),
 * before allocation: percent (half up, then the cap) or fixed, clamped
 * to the base. `unitCount` is used for a fixed amount per item.
 */
export function valueAmount(
  value: PromotionValue,
  base: number,
  perItem?: { unitPrices: number[] },
): number {
  let amount: number;
  if (value.kind === "percent") {
    amount = percentOf(base, value.percent ?? 0);
    if (value.maxDiscountSatang != null)
      amount = Math.min(amount, value.maxDiscountSatang);
  } else if (value.appliesOnEachItem && perItem) {
    const each = value.fixedSatang ?? 0;
    amount = perItem.unitPrices.reduce((s, p) => s + Math.min(each, p), 0);
  } else {
    amount = value.fixedSatang ?? 0;
  }
  return Math.max(0, Math.min(amount, base));
}
