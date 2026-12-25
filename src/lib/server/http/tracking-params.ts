/**
 * Ad-click URLs and the edge cache.
 *
 * The adapter keys `caches.default` on the full URL (see cache-policy.ts),
 * so `?utm_source=…`, `?fbclid=…` and `?gclid=…` made every ad click a
 * cache miss and a cold server render, even when the same page without
 * the parameters was already cached.
 *
 * `trackingParamCacheHook` looks up the URL without those parameters and,
 * on a hit, answers with the cached page. It sits innermost in the hook
 * chain so the analytics page-view hook still runs and still sees the
 * original URL (UTM attribution is kept). It only reads the cache: a page
 * rendered for a tagged URL is never stored under the clean key, so a
 * page that reacted to a parameter can never leak to other visitors.
 * Hits are marked `private` so the tagged URL does not get its own edge
 * entry.
 */
import type { Handle } from "@sveltejs/kit";
import { hasPersonalisingCookie } from "./cache-policy";

/** Click ids and campaign tags that never change what a page renders. */
export const TRACKING_PARAM_RE =
  /^(?:utm_[a-z_]+|fbclid|gclid|gbraid|wbraid|dclid|msclkid|ttclid|twclid|igshid|mc_cid|mc_eid)$/i;

/** The URL without tracking params, or null when it has none. */
export function stripTrackingParams(url: URL): URL | null {
  const keys = [...new Set(url.searchParams.keys())];
  const drop = keys.filter((k) => TRACKING_PARAM_RE.test(k));
  if (drop.length === 0) return null;
  const clean = new URL(url);
  for (const k of drop) clean.searchParams.delete(k);
  return clean;
}

export const TRACKED_HIT_CACHE_CONTROL = "private, max-age=60";

interface MatchCache {
  match(request: Request): Promise<Response | undefined>;
}

export const trackingParamCacheHook: Handle = async ({ event, resolve }) => {
  const { request, url } = event;
  if (request.method !== "GET") return resolve(event);
  if (event.locals.surface === "admin") return resolve(event);
  if (url.pathname.startsWith("/api/") || url.pathname.startsWith("/_app/")) {
    return resolve(event);
  }
  // Same rule as the adapter's own cache: cookieless, anonymous visitors.
  if (event.locals.user) return resolve(event);
  if (hasPersonalisingCookie(request.headers.get("cookie"))) {
    return resolve(event);
  }
  if ((request.headers.get("cache-control") ?? "").includes("no-cache")) {
    return resolve(event);
  }
  const clean = stripTrackingParams(url);
  if (!clean) return resolve(event);
  const cache = (
    event.platform as { caches?: { default?: MatchCache } } | undefined
  )?.caches?.default;
  if (!cache) return resolve(event);

  let hit: Response | undefined;
  try {
    hit = await cache.match(new Request(clean.toString(), { method: "GET" }));
  } catch {
    hit = undefined;
  }
  if (!hit) return resolve(event);
  const response = new Response(hit.body, hit);
  response.headers.set("cache-control", TRACKED_HIT_CACHE_CONTROL);
  response.headers.set("x-cache-normalized", "1");
  return response;
};
