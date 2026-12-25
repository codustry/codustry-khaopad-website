import type { Cookies } from "@sveltejs/kit";
import { cookieName } from "$lib/paraglide/runtime";
import { DEFAULT_LOCALE, localePath, toLocale } from "$lib/i18n";

/**
 * Redirect an unprefixed shop path (`/products/kit`) to its locale-prefixed
 * route (`/th/products/kit`).
 *
 * The real routes live under `/[locale]/`. Without this, `/products/kit`
 * falls into `[locale]/[...slug]` with locale "products" and 404s — and
 * that is exactly the URL older structured data, emails and shared links
 * point at.
 *
 * - No locale cookie (crawlers, first visits): 301 to the default locale,
 *   so search engines consolidate onto the prefixed URL.
 * - Locale cookie present: 302 to that locale, `no-store` — a cookie-based
 *   answer must not be remembered as permanent or shared by a cache.
 */
export function localeRedirect(
  cookies: Cookies,
  url: URL,
  path: string,
): Response {
  const cookieLocale = cookies.get(cookieName);
  const locale = toLocale(cookieLocale ?? DEFAULT_LOCALE);
  const location = localePath(locale, path) + url.search;
  return new Response(null, {
    status: cookieLocale ? 302 : 301,
    headers: {
      location,
      "cache-control": cookieLocale
        ? "private, no-store"
        : "public, max-age=3600",
      vary: "Cookie",
    },
  });
}
