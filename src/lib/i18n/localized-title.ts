/**
 * The title to show for a record with per-locale localizations: the
 * given locale first (the admin's own language in the admin), then
 * English, then any non-empty title. Blank titles are skipped, so an
 * empty Thai row never hides the English one.
 */
export function localizedTitle(
  localizations:
    | Partial<Record<string, { title?: string | null } | null | undefined>>
    | null
    | undefined,
  locale: string,
): string | undefined {
  if (!localizations) return undefined;
  const ok = (v: { title?: string | null } | null | undefined) =>
    v?.title && v.title.trim() ? v.title : undefined;
  return (
    ok(localizations[locale]) ??
    ok(localizations.en) ??
    Object.values(localizations).map(ok).find(Boolean)
  );
}
