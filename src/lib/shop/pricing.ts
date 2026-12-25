/**
 * Cost, margin and weight helpers for the product editor. Pure; money is
 * integer satang throughout (see $plugins/shop/money), weight is stored
 * in grams (`shop_product_variants.weight_grams`).
 */

export type Margin = { profitSatang: number; marginPercent: number };

/**
 * Profit and margin for one unit: (price − cost) and (price − cost) /
 * price, rounded to one decimal. Null when either amount is missing or
 * the price is not positive, so the editor shows "–" rather than a
 * misleading 100%.
 */
export function marginOf(
  priceSatang: number | null,
  costSatang: number | null,
): Margin | null {
  if (priceSatang == null || costSatang == null) return null;
  if (!Number.isFinite(priceSatang) || !Number.isFinite(costSatang)) {
    return null;
  }
  if (priceSatang <= 0 || costSatang < 0) return null;
  const profitSatang = priceSatang - costSatang;
  const marginPercent = Math.round((profitSatang / priceSatang) * 1000) / 10;
  return { profitSatang, marginPercent };
}

export const WEIGHT_UNITS = ["g", "kg"] as const;
export type WeightUnit = (typeof WEIGHT_UNITS)[number];

/** Largest weight the editor accepts: 1,000 kg. */
export const MAX_WEIGHT_GRAMS = 1_000_000;

/**
 * "1.25" kg → 1250 g. "" → null (no weight). Anything that is not a
 * non-negative number within range → undefined (invalid input).
 */
export function toGrams(
  raw: string,
  unit: WeightUnit,
): number | null | undefined {
  const s = raw.trim();
  if (s === "") return null;
  if (!/^\d+(?:\.\d{1,3})?$/.test(s)) return undefined;
  const grams = Math.round(Number(s) * (unit === "kg" ? 1000 : 1));
  if (!Number.isSafeInteger(grams) || grams > MAX_WEIGHT_GRAMS) {
    return undefined;
  }
  return grams;
}

/** Stored grams → the value and unit the editor shows. */
export function fromGrams(grams: number | null): {
  value: string;
  unit: WeightUnit;
} {
  if (grams == null) return { value: "", unit: "g" };
  if (grams >= 1000 && grams % 10 === 0) {
    return { value: String(grams / 1000), unit: "kg" };
  }
  return { value: String(grams), unit: "g" };
}
