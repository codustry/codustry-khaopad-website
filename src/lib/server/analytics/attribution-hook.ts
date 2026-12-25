import type { Handle } from "@sveltejs/kit";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import { ATTRIBUTION_COOKIE, recordTouch } from "./attribution";

/**
 * Records first/last-touch attribution on storefront page loads
 * (see ./attribution.ts). Runs BEFORE resolve(), because cookies can't
 * be set once the response exists.
 *
 * Only full page loads on the public surface count: no admin, API,
 * feed, sitemap or SvelteKit data requests. Requests without a consent
 * cookie and without an attribution cookie return straight away, so a
 * cookieless visitor costs nothing here and their edge-cached response
 * is untouched.
 */
export const attributionHook: Handle = async ({ event, resolve }) => {
  try {
    const { url, request, cookies } = event;
    const path = url.pathname;
    if (
      request.method === "GET" &&
      event.locals.surface !== "admin" &&
      !event.isDataRequest &&
      !path.startsWith("/api/") &&
      !path.startsWith("/_app/") &&
      !path.startsWith("/admin") &&
      !path.startsWith("/feed") &&
      !path.startsWith("/sitemap") &&
      !path.endsWith("/__data.json") &&
      path !== "/robots.txt" &&
      !/\.[a-z0-9]{2,5}$/i.test(path)
    ) {
      const rawConsent = cookies.get(CONSENT_COOKIE);
      if (rawConsent || cookies.get(ATTRIBUTION_COOKIE)) {
        const consent = parseConsent(rawConsent);
        recordTouch(cookies, url, {
          referrer: request.headers.get("referer"),
          consent,
        });
      }
    }
  } catch {
    /* attribution never blocks a page */
  }
  return resolve(event);
};
