import type { Handle, RequestEvent } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { background } from "$lib/server/background";
import {
  normalizeFromPath,
  recordNotFound,
  recordRedirectHit,
  resolveRedirect,
  shouldLogNotFound,
} from "./redirects";

/**
 * Redirects + 404 log hook.
 *
 * Runs AFTER `resolve()` and acts only on a public GET/HEAD that came
 * back 404, so:
 *   - an existing page always wins over a redirect row (the same rule
 *     other platforms use: a redirect never shadows a live URL);
 *   - a request that succeeds costs nothing — no D1 query at all.
 *
 * On a 404 it looks up `redirects`. A match answers with a 301/302 (the
 * hit counter is bumped in the background); no match counts the path in
 * `not_found_daily` and returns the original 404 untouched.
 *
 * SvelteKit data requests (`__data.json`, client-side navigation) are
 * skipped: a raw 301 there would hand the client router an HTML page.
 * Shoppers who follow an old link from outside arrive with a full page
 * load, which is the case this exists for.
 */
export const redirectsHook: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  if (response.status !== 404) return response;
  try {
    return (await handleNotFound(event)) ?? response;
  } catch {
    // A redirect lookup must never turn a 404 into a 500.
    return response;
  }
};

function supportedLocalesOf(event: RequestEvent): string[] {
  return (event.platform?.env?.SUPPORTED_LOCALES ?? "en,th")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function handleNotFound(event: RequestEvent): Promise<Response | null> {
  const method = event.request.method;
  if (method !== "GET" && method !== "HEAD") return null;
  if (event.locals.surface === "admin") return null;
  if (!event.locals.platformReady) return null;
  if (event.isDataRequest || event.url.pathname.endsWith("/__data.json")) {
    return null;
  }
  const env = event.platform?.env;
  if (!env?.DB) return null;
  const db = drizzle(env.DB);
  const path = event.url.pathname;

  const hit = await resolveRedirect(
    db,
    path,
    event.url.search,
    supportedLocalesOf(event),
  );
  if (hit) {
    background(event.platform, recordRedirectHit(db, hit.id));
    return new Response(null, {
      status: hit.statusCode,
      headers: {
        Location: hit.location,
        // Short edge lifetime: an admin who deletes or edits a redirect
        // sees the change within minutes, not whenever the cache evicts.
        "Cache-Control": "public, max-age=300",
      },
    });
  }

  const logged = normalizeFromPath(path);
  if (logged && shouldLogNotFound(logged)) {
    background(event.platform, recordNotFound(db, logged));
  }
  return null;
}
