/**
 * The title to show for a record with per-locale localizations, in the
 * admin's own language where one exists: the given locale first, then
 * English, then Thai, then any other non-empty title. Blank titles are
 * skipped, so an empty Thai row never hides the English one, and the
 * result is trimmed.
 *
 * Without a fallback it returns `undefined` when no locale has a title
 * (shop records pick their own fallback); with one (usually the slug) it
 * always returns a string.
 */
type Localizations =
  | Partial<Record<string, { title?: string | null } | null | undefined>>
  | null
  | undefined;

export function localizedTitle(
  localizations: Localizations,
  locale: string,
): string | undefined;
export function localizedTitle(
  localizations: Localizations,
  locale: string,
  fallback: string,
): string;
export function localizedTitle(
  localizations: Localizations,
  locale: string,
  fallback?: string,
): string | undefined {
  const title = (l: string) => localizations?.[l]?.title?.trim() || undefined;
  const found =
    title(locale) ??
    title("en") ??
    title("th") ??
    Object.keys(localizations ?? {})
      .map(title)
      .find(Boolean);
  return found ?? fallback;
}
