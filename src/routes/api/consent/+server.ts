import { json } from "@sveltejs/kit";
import {
  CONSENT_COOKIE,
  CONSENT_MAX_AGE_S,
  CONSENT_VERSION,
  serializeConsent,
} from "$lib/consent";
import { recordTouch } from "$lib/server/analytics/attribution";
import type { RequestHandler } from "./$types";

/**
 * POST /api/consent
 *
 * Records a visitor's cookie-consent decision in a first-party cookie.
 * Payload is a multipart form with optional booleans `analytics` and
 * `marketing` (presence = opted in). Always sets `ts` to now.
 *
 * No body parsing dependencies, no third-party calls. Same-site Lax
 * so the cookie survives normal navigation but isn't sent on
 * cross-origin POSTs.
 *
 * Optional `landing` (path + query of the page the banner was on) and
 * `referrer` (that page's document.referrer) let a first visit's
 * source be attributed at the moment analytics consent is given: the
 * landing page itself was rendered before there was consent, so the
 * attribution hook could not record it. Without analytics consent the
 * attribution cookie is deleted instead (see analytics/attribution.ts).
 */
export const POST: RequestHandler = async ({ request, cookies, url }) => {
  const form = await request.formData();
  const analytics = form.get("analytics") !== null;
  const marketing = form.get("marketing") !== null;
  const record = {
    ts: new Date().toISOString(),
    analytics,
    marketing,
    v: CONSENT_VERSION,
  };
  cookies.set(CONSENT_COOKIE, serializeConsent(record), {
    path: "/",
    httpOnly: false, // readable by client so the banner can hide
    sameSite: "lax",
    secure: true,
    maxAge: CONSENT_MAX_AGE_S,
  });
  try {
    const landingRaw = form.get("landing");
    const referrerRaw = form.get("referrer");
    let landing: URL | null = null;
    if (typeof landingRaw === "string" && landingRaw.startsWith("/")) {
      const candidate = new URL(landingRaw.slice(0, 2048), url.origin);
      if (candidate.origin === url.origin) landing = candidate;
    }
    recordTouch(cookies, url, {
      path: landing?.pathname ?? "/",
      // No landing page means no tags to read: an empty query.
      params: landing?.searchParams ?? new URLSearchParams(),
      referrer:
        typeof referrerRaw === "string" ? referrerRaw.slice(0, 2048) : null,
      consent: { analytics, marketing },
    });
  } catch {
    /* attribution never fails the consent write */
  }
  return json({ ok: true, consent: record });
};
