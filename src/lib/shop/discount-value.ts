/**
 * The "Value" cell of the admin discounts list.
 *
 * A legacy (v1) code always carries its value in `value_percent` /
 * `value_satang`. A promotion (engine v2) mirrors a single percent or
 * fixed amount there too, but a spend-tier, buy X get Y or gift
 * promotion has no single value and leaves `value_percent` at 0. Those
 * show a dash; their detail page spells the rules out.
 */
import { formatMoney, type FormatLocale } from "$lib/i18n/format";

export type DiscountValueRow = {
  engineVersion: number | null;
  kind: string;
  valuePercent: number | null;
  valueSatang: number | null;
};

export function discountValueText(
  row: DiscountValueRow,
  locale: FormatLocale,
): string {
  const v2 = row.engineVersion === 2;
  if (row.kind === "percent" && row.valuePercent != null) {
    if (v2 && !(row.valuePercent > 0)) return "—";
    return `${row.valuePercent}%`;
  }
  if (row.kind === "fixed_satang" && row.valueSatang != null) {
    if (v2 && !(row.valueSatang > 0)) return "—";
    return formatMoney(row.valueSatang, locale);
  }
  return "—";
}
