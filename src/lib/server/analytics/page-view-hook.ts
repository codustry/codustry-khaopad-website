import type { Handle } from "@sveltejs/kit";
import { background } from "$lib/server/background";

/**
 * Analytics page_view hook — fires ONCE per public HTML page load.
 *
 * Skip conditions (in order of frequency):
 *   - Non-GET (POST/PATCH/DELETE/etc. — not a page view)
 *   - Admin surface (/admin/* — internal traffic, not audience metric)
 *   - API routes (/api/* — data endpoints, not pages)
 *   - Static asset paths (favicon, sitemap.xml, robots.txt, RSS)
 *   - Response with Accept header pointing at JSON (SvelteKit client
 *     navigation prefetch fetches JSON, not HTML)
 *
 * Fired AFTER resolve() so the response status is known — a 4xx/5xx
 * doesn't count as a page view. Never blocks the response; the insert
 * runs under `waitUntil`.
 *
 * Pages served from the edge cache never reach this hook (the adapter
 * answers them before SvelteKit runs), so D1 page_view counts are a
 * lower bound on traffic to cacheable pages. See
 * `$lib/server/http/cache-policy.ts`.
 */
export const analyticsPageViewHook: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  // Late-bind the import so a broken analytics module never breaks
  // the whole hook chain.
  try {
    if (event.request.method !== "GET") return response;
    if (event.locals.surface === "admin") return response;
    if (!event.locals.platformReady) return response;
    const path = event.url.pathname;
    if (
      path.startsWith("/api/") ||
      path.startsWith("/_app/") ||
      path === "/favicon.png" ||
      path === "/favicon.ico" ||
      path === "/robots.txt" ||
      path === "/agents.md" ||
      path === "/llms.txt" ||
      path.startsWith("/sitemap") ||
      path.startsWith("/feed")
    ) {
      return response;
    }
    // SPA client-navigation data fetches — SvelteKit hits
    // `/<path>/__data.json?...` on every soft nav; if we don't skip
    // these, every navigation fires TWO page_views (initial SSR + the
    // subsequent data-only fetch). The `Accept: application/json`
    // check from the initial commit isn't reliable — SvelteKit sends
    // default Accept. Filter on the URL shape + on SvelteKit's
    // `isDataRequest` flag (set by the runtime for internal fetches).
    if (
      path.endsWith("/__data.json") ||
      event.url.searchParams.has("x-sveltekit-invalidated") ||
      // isDataRequest exists on SvelteKit >=2 for exactly this case
      (event as unknown as { isDataRequest?: boolean }).isDataRequest === true
    ) {
      return response;
    }
    // Count only successful renders (2xx). 3xx redirects don't count
    // as viewed pages — an auth redirect at `/admin` → `/admin/login`
    // shouldn't inflate homepage view counts. 4xx/5xx errors also
    // aren't real content-served pages.
    if (response.status >= 300) return response;
    const env = event.platform?.env;
    if (!env) return response;
    const { track, buildEventContext, ANONYMOUS_SESSION_ID } =
      await import("$lib/server/analytics/track");
    const { readCartSession } = await import("$plugins/shop/cart-cookie");
    // Read, never mint: by now the response exists, and SvelteKit makes
    // `cookies.set` throw after resolve(). Minting here used to throw on
    // every cookieless visit, the catch swallowed it, and the page view
    // was never recorded. A page view is no reason to plant a 30-day
    // identifier on a visitor either.
    const sessionId = readCartSession(event.cookies) ?? ANONYMOUS_SESSION_ID;
    const localeMatch = /^\/([a-z]{2})\//.exec(path);
    // Under waitUntil, so the insert is not cancelled with the response.
    background(
      event.platform,
      track(
        env.DB,
        "page_view",
        { title: undefined },
        buildEventContext({
          url: event.url,
          request: event.request,
          sessionId,
          userId: event.locals.user?.id ?? null,
          locale: localeMatch?.[1] ?? event.locals.locale ?? "en",
        }),
      ),
    );
  } catch {
    /* analytics failure never blocks a request */
  }
  return response;
};
