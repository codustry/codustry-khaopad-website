import { json } from "@sveltejs/kit";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import { background } from "$lib/server/background";
import {
  consentRecordFor,
  consentSettings,
  maybePruneConsentEvents,
  recordConsentEvent,
  writeConsentCookie,
  type ConsentSource,
} from "$lib/server/consent";
import { requestIpHash } from "$lib/server/forms";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import { recordTouch } from "$lib/server/analytics/attribution";
import type { RequestHandler } from "./$types";

/** Sources a browser may claim; checkout and admin are server-side only. */
const CLIENT_SOURCES: readonly ConsentSource[] = [
  "banner",
  "footer",
  "account",
];

/**
 * POST /api/consent
 *
 * Records a visitor's cookie-consent decision in the server-side
 * consent log (`consent_events`, the proof of consent) and in a
 * first-party cookie (the visitor's own copy, which client-side gates
 * read). Payload is a multipart form with optional booleans
 * `analytics`, `marketing` and `personalisation` (presence = opted in)
 * and `source` (`banner`, `footer` or `account`). Always sets `ts` to
 * now and `pv` to the operator's current policy version.
 *
 * No third-party calls. Same-site Lax so the cookie survives normal
 * navigation but isn't sent on cross-origin POSTs.
 *
 * Optional `landing` (path + query of the page the banner was on) and
 * `referrer` (that page's document.referrer) let a first visit's
 * source be attributed at the moment analytics consent is given: the
 * landing page itself was rendered before there was consent, so the
 * attribution hook could not record it. Without analytics consent the
 * attribution cookie is deleted instead (see analytics/attribution.ts).
 */
export const POST: RequestHandler = async ({
  request,
  cookies,
  url,
  locals,
  platform,
  getClientAddress,
}) => {
  const crossOrigin = requireSameOrigin(request, url);
  if (crossOrigin) return crossOrigin;
  const form = await request.formData();
  const analytics = form.get("analytics") !== null;
  const marketing = form.get("marketing") !== null;
  const personalisation = form.get("personalisation") !== null;
  const sourceRaw = String(form.get("source") ?? "banner");
  const source = (CLIENT_SOURCES as readonly string[]).includes(sourceRaw)
    ? (sourceRaw as ConsentSource)
    : "banner";

  const settings = consentSettings(
    (await locals.content?.getSettings().catch(() => null)) ?? null,
  );
  const previous = parseConsent(cookies.get(CONSENT_COOKIE));
  const record = consentRecordFor(
    { analytics, marketing, personalisation },
    settings.policyVersion,
    previous.id,
  );

  const env = platform?.env;
  if (env?.DB) {
    const ipHash = await requestIpHash(
      getClientAddress,
      env.BETTER_AUTH_SECRET,
    );
    // Log first: a decision the server could not record must not look
    // saved, so the cookie is written only after the row exists.
    try {
      await recordConsentEvent(env.DB, {
        userId: locals.user?.id ?? null,
        anonId: record.id,
        purposes: { analytics, marketing, personalisation },
        policyVersion: settings.policyVersion,
        source,
        ipHash: ipHash ?? null,
      });
    } catch (err) {
      console.warn(
        "[consent] log write failed:",
        err instanceof Error ? err.message : err,
      );
      return json({ ok: false, code: "CONSENT_LOG_FAILED" }, { status: 503 });
    }
    background(platform, maybePruneConsentEvents(env, settings.retentionDays));
  }
  writeConsentCookie(cookies, record);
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
