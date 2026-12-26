/**
 * POST /api/analytics/track — client-side beacon receiver.
 *
 * Body: { name: CanonicalEventName, properties: Record<string, unknown> }
 *
 * Public and anonymous, so every write is bounded:
 *   - same-origin only (403), via the shared requireSameOrigin guard;
 *   - body capped at 4 KB (413);
 *   - the event must be one a browser sends; server-only events
 *     (purchase, refund, subscribe, form_submit, comment_submit) and
 *     unknown names are refused (400);
 *   - properties are cut to that event's catalog keys, values truncated
 *     (see $lib/server/analytics/beacon.ts);
 *   - a per-IP limit through the optional ANALYTICS_RATE_LIMITER
 *     binding (429), keyed on the keyed IP hash.
 *
 * Visitor identity: the shop cart cookie when the visitor already has
 * one, else "anonymous". This endpoint never sets a cookie (it used to
 * mint a 30-day identifier for every visitor, without consent).
 */
import { json } from "@sveltejs/kit";
import {
  ANONYMOUS_SESSION_ID,
  buildEventContext,
  trackDynamic,
} from "$lib/server/analytics/track";
import { parseBeacon } from "$lib/server/analytics/beacon";
import { requestIpHash } from "$lib/server/forms";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import { readCartSession } from "$plugins/shop/cart-cookie";
import { toLocale } from "$lib/i18n";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({
  request,
  url,
  cookies,
  locals,
  platform,
  getClientAddress,
}) => {
  const env = platform?.env;
  if (!env)
    return json({ ok: false, code: "PLATFORM_NOT_READY" }, { status: 503 });

  const crossOrigin = requireSameOrigin(request, url);
  if (crossOrigin) return crossOrigin;

  const limiter = env.ANALYTICS_RATE_LIMITER;
  if (limiter) {
    const ipHash = await requestIpHash(
      getClientAddress,
      env.BETTER_AUTH_SECRET,
    );
    if (ipHash) {
      // Fails open on a binding hiccup: analytics is never worth an error.
      const { success } = await limiter
        .limit({ key: `analytics|${ipHash}` })
        .catch(() => ({ success: true }));
      if (!success) {
        return json({ ok: false, code: "RATE_LIMITED" }, { status: 429 });
      }
    }
  }

  const beacon = await parseBeacon(request);
  if (!beacon.ok) {
    return json({ ok: false, code: beacon.code }, { status: beacon.status });
  }

  const sessionId = readCartSession(cookies) ?? ANONYMOUS_SESSION_ID;
  const locale = /^\/([a-z]{2})\//.exec(url.pathname)?.[1] ?? "en";
  const context = buildEventContext({
    url,
    request,
    sessionId,
    userId: locals.user?.id ?? null,
    locale: toLocale(locale),
  });

  await trackDynamic(env.DB, beacon.name, beacon.properties, context);
  return json({ ok: true });
};
