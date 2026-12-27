/**
 * Display helpers for the implicit "Default" variant.
 *
 * A product without options has one variant titled "Default". That word
 * is engine data, not something the owner typed, so the admin never
 * shows it: a line reads "Linen Kitchen Apron", not
 * "Linen Kitchen Apron — Default", in Thai or in English. Stored
 * snapshots keep the old text; only the display changes.
 */

const DEFAULT_TITLE = "default";

/** True for the implicit variant ("Default", any case, or empty). */
export function isDefaultVariant(title: string | null | undefined): boolean {
  const t = (title ?? "").trim().toLowerCase();
  return t === "" || t === DEFAULT_TITLE;
}

/** The variant title to show, or "" for the implicit default variant. */
export function variantLabel(title: string | null | undefined): string {
  return isDefaultVariant(title) ? "" : (title ?? "").trim();
}

/**
 * An order-line title without a trailing default-variant suffix:
 * "Teapot — Default" → "Teapot". Other titles are returned unchanged.
 */
export function lineTitle(title: string | null | undefined): string {
  const t = (title ?? "").trim();
  return t.replace(/\s+[—–-]\s+default$/i, "");
}
