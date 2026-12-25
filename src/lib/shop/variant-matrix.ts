/**
 * Option → variant matrix for the product editor's single-pass create.
 *
 * Shared by the form (to draw one row per combination as options are
 * typed) and the create action (to map the posted rows back to option
 * values), so both sides agree on what a row key means.
 *
 * A row key is the option value indices joined by "-": with options
 * Colour (Natural, Indigo) and Size (S, M), "1-0" is Indigo / S. A
 * product without options has a single row keyed "default".
 */

/** Shopify convention, and the `shop_product_options.position` range. */
export const MAX_OPTIONS = 3;
export const MAX_OPTION_VALUES = 50;
/** Upper bound on generated variants, so a typo cannot post 10,000 rows. */
export const MAX_VARIANTS = 100;
export const DEFAULT_VARIANT_KEY = "default";

export type OptionDraft = { name: string; values: string[] };

/**
 * "Natural, Indigo ,natural,," → ["Natural", "Indigo"]: comma or
 * newline separated, trimmed, empty and case-insensitive duplicates
 * dropped (first spelling wins).
 */
export function parseOptionValues(raw: string): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const part of raw.split(/[,\n]/)) {
    const value = part.trim().slice(0, 100);
    if (!value) continue;
    const key = value.toLocaleLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

/** Options that would generate variants: a name and at least one value. */
export function usableOptions(options: readonly OptionDraft[]): OptionDraft[] {
  return options
    .filter((o) => o.name.trim() !== "" && o.values.length > 0)
    .slice(0, MAX_OPTIONS);
}

/** Every combination of value indices, first option varying slowest. */
export function variantCombinations(
  options: readonly OptionDraft[],
): number[][] {
  const usable = usableOptions(options);
  if (usable.length === 0) return [];
  let combos: number[][] = [[]];
  for (const opt of usable) {
    const next: number[][] = [];
    for (const combo of combos) {
      for (let i = 0; i < opt.values.length; i++) next.push([...combo, i]);
    }
    combos = next;
  }
  return combos;
}

export function comboKey(combo: readonly number[]): string {
  return combo.length === 0 ? DEFAULT_VARIANT_KEY : combo.join("-");
}

/** "1-0" → [1, 0]; null for anything that is not a key. */
export function parseComboKey(key: string): number[] | null {
  if (key === DEFAULT_VARIANT_KEY) return [];
  if (!/^\d{1,3}(?:-\d{1,3}){0,2}$/.test(key)) return null;
  return key.split("-").map(Number);
}

/** "Indigo / S" — the same shape as `title_cached`. */
export function comboTitle(
  options: readonly OptionDraft[],
  combo: readonly number[],
): string {
  const usable = usableOptions(options);
  return combo
    .map((vi, oi) => usable[oi]?.values[vi] ?? "")
    .filter(Boolean)
    .join(" / ");
}
