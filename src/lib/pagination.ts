/**
 * Offset pagination helpers shared by list loaders and their pages.
 */

/** Upper bound on `?page=` so a crafted value can't build a huge OFFSET. */
export const MAX_PAGE = 10_000;

/** Parse `?page=`: integers >= 1 only; anything else is page 1. */
export function parsePage(raw: string | null | undefined): number {
  if (!raw || !/^\d+$/.test(raw.trim())) return 1;
  const n = Number(raw.trim());
  if (!Number.isSafeInteger(n) || n < 1) return 1;
  return Math.min(n, MAX_PAGE);
}

/** Number of pages for `total` rows at `limit` per page (at least 1). */
export function pageCount(total: number, limit: number): number {
  if (!Number.isFinite(total) || total <= 0 || limit <= 0) return 1;
  return Math.ceil(total / limit);
}

/**
 * Relative href (`?a=b&page=n`) for page `n`, keeping every other query
 * parameter. Page 1 drops the parameter so it stays the canonical URL.
 */
export function pageHref(search: URLSearchParams | string, n: number): string {
  const params = new URLSearchParams(search);
  if (n <= 1) params.delete("page");
  else params.set("page", String(n));
  const qs = params.toString();
  return qs ? `?${qs}` : "?";
}
