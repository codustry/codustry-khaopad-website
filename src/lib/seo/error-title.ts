/**
 * `<title>` for the (www) error page: `404 — Operator Name`.
 *
 * Prefers the operator's `siteName` setting (from the (www) layout's
 * `siteSettings`); falls back to `fallback` (the Paraglide `site_name`) when
 * unset/blank or when layout data is unavailable (e.g. the layout load failed).
 */
export const errorPageTitle = (
  status: number,
  siteName: unknown,
  fallback: string,
): string => {
  const brand =
    typeof siteName === "string" && siteName.trim() !== ""
      ? siteName.trim()
      : fallback;
  return `${status} — ${brand}`;
};
