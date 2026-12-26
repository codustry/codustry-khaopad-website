/**
 * Option filtering for Combobox and ResourcePicker.
 *
 * - Case-insensitive and accent-insensitive ("cafe" finds "Café").
 * - Every whitespace-separated term must appear somewhere ("tote can"
 *   finds "Canvas Tote Bag"), in any order.
 * - Thai has no case and no word spaces, so a Thai query is a substring
 *   match; NFC normalisation keeps tone marks typed in a different order
 *   from failing to match.
 * - Prefix matches rank before mid-string matches, then original order,
 *   so the list does not jump around while typing.
 */
export function normalizeForSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Mn}/gu, (mark) =>
      // Keep Thai vowel and tone marks: they are letters, not accents.
      /[฀-๿]/.test(mark) ? mark : "",
    )
    .normalize("NFC")
    .toLocaleLowerCase()
    .trim();
}

export type FilterableOption = {
  label: string;
  /** Extra text to match on (SKU, email, slug) that is not displayed. */
  keywords?: string[];
};

export function filterOptions<T extends FilterableOption>(
  options: readonly T[],
  query: string,
): T[] {
  const terms = normalizeForSearch(query).split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [...options];
  const scored: { option: T; index: number; prefix: boolean }[] = [];
  options.forEach((option, index) => {
    const label = normalizeForSearch(option.label);
    const haystack = [
      label,
      ...(option.keywords ?? []).map(normalizeForSearch),
    ].join(" ");
    if (terms.every((t) => haystack.includes(t))) {
      scored.push({ option, index, prefix: label.startsWith(terms[0]) });
    }
  });
  scored.sort(
    (a, b) => Number(b.prefix) - Number(a.prefix) || a.index - b.index,
  );
  return scored.map((s) => s.option);
}
