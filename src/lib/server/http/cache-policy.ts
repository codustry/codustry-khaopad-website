/**
 * Cache-Control policy for every response the Worker produces.
 *
 * ## The cache contract
 *
 * @sveltejs/adapter-cloudflare's worker puts every GET response whose
 * status is cacheable (200, 203, 204, 300, 301, ...; < 400) and whose
 * Cache-Control does not say `private`, `no-cache` or `no-store` into
 * `caches.default`, keyed by URL alone. It also LOOKS UP that cache
 * before the request reaches SvelteKit, so a cache hit runs no hook at
 * all: no session lookup, no analytics, no fresh CSP nonce. The Cache
 * API ignores `Vary: Cookie`, so varying is not an option.
 *
 * Therefore a publicly cacheable response must be identical for every
 * visitor who could request that URL. Concretely:
 *
 *  1. A response built for a request that carries a personalising
 *     cookie (consent, cart, auth session, order access) or a signed-in
 *     user is `private, no-store`. Its body may contain that visitor's
 *     state (cart badge, consent, account links), so no shared cache may
 *     keep it.
 *  2. A response that sets a cookie is `private, no-store`. The adapter
 *     would otherwise store it with only the Set-Cookie header stripped.
 *  3. Error responses (status >= 400) are `no-store`, so a transient
 *     failure is not replayed from the browser cache for a day.
 *  4. Cookieless public pages stay cacheable, and their SSR output must
 *     not depend on anything but the URL. Per-visitor state on those
 *     pages (consent banner, cart badge) is reconciled in the browser
 *     from the visitor's own cookies or a no-store API call.
 *
 * A cookie-bearing visitor can still be SERVED a page cached from a
 * cookieless request (the lookup happens before any of this runs).
 * That is safe by rule 4: such a page holds no one's personal state.
 *
 * Route-level Cache-Control headers (sitemaps, robots.txt, public JSON
 * APIs, media) are kept, except where rules 2 and 3 apply.
 */

/** Cookies whose presence means the rendered page may be personal. */
export const PERSONALISING_COOKIE_RE =
  /^(?:__Secure-|__Host-)?(?:khaopad_|better-auth[.-])/;

/** Paths whose response is per-visitor by definition (#146). */
export function isShopFunnelPath(path: string): boolean {
  // `account` (v3.17 D1) is per-visitor by definition: order history +
  // saved addresses. Public-caching it would serve one customer's
  // orders to the next visitor on the same PoP — same failure mode as
  // the original cart bug. The unprefixed paths are redirect stubs; a
  // 303 keyed on a cookie is as personal as the page it forwards to.
  return /^(?:\/[a-z]{2})?\/(cart|checkout|lookup|order|account)(\/|$)/.test(
    path,
  );
}

/** True when the Cookie header carries any personalising cookie. */
export function hasPersonalisingCookie(cookieHeader: string | null): boolean {
  if (!cookieHeader) return false;
  for (const part of cookieHeader.split(";")) {
    const name = part.split("=", 1)[0]?.trim() ?? "";
    if (name && PERSONALISING_COOKIE_RE.test(name)) return true;
  }
  return false;
}

export const NO_STORE = "no-store";
export const PRIVATE_NO_STORE = "private, no-store";
export const MEDIA_CACHE =
  "public, max-age=86400, stale-while-revalidate=604800";
export const ARTICLE_CACHE =
  "public, max-age=120, s-maxage=600, stale-while-revalidate=86400";
export const PAGE_CACHE =
  "public, max-age=60, s-maxage=300, stale-while-revalidate=86400";

export interface CachePolicyInput {
  path: string;
  status: number;
  /** The request's Cookie header. */
  cookieHeader: string | null;
  /** A session resolved for this request. */
  signedIn: boolean;
  /** The response carries Set-Cookie. */
  setsCookie: boolean;
  /** Cache-Control the route already set, if any. */
  existing: string | null;
}

function isPublic(value: string): boolean {
  return !/(?:private|no-store|no-cache)/i.test(value);
}

/**
 * The Cache-Control value to send, or null to leave the response's own
 * header untouched.
 */
export function cacheControlFor(input: CachePolicyInput): string | null {
  const { path, status, existing } = input;
  const isAdmin = path === "/admin" || path.startsWith("/admin/");

  if (isAdmin) return existing ?? NO_STORE;
  // Rule 3: never cache a failure, whatever the route asked for.
  if (status >= 400) return NO_STORE;
  // Rule 2: a response that sets a cookie is about this visitor.
  if (input.setsCookie && (existing === null || isPublic(existing))) {
    return PRIVATE_NO_STORE;
  }
  if (existing !== null) return null;

  if (isShopFunnelPath(path)) {
    // Cart/checkout/order HTML is per-visitor state (#146). `private`
    // would only stop shared caches; `no-store` also stops the browser
    // from replaying a pre-mutation cart on back/forward.
    return NO_STORE;
  }
  if (path.startsWith("/api/media/")) {
    // Blobs are immutable per id; only a 2xx earns the long TTL.
    return status >= 200 && status < 300 ? MEDIA_CACHE : NO_STORE;
  }
  if (path.startsWith("/api/")) return NO_STORE;

  // Rule 1: the page was rendered for someone in particular.
  if (input.signedIn || hasPersonalisingCookie(input.cookieHeader)) {
    return PRIVATE_NO_STORE;
  }
  // `/` redirects by Accept-Language and the locale cookie.
  if (path === "/") return PRIVATE_NO_STORE;

  // codustry.com: /updates/<slug> is the site's article route too.
  if (/\/(blog|updates)\/[^/]+$/.test(path)) return ARTICLE_CACHE;
  return PAGE_CACHE;
}
