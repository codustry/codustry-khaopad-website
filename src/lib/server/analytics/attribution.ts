/**
 * Order attribution: first-touch and last-touch marketing source.
 *
 * A first-party cookie (`kp_attr`) remembers where the visitor came
 * from. The cart copies it when it changes, and checkout snapshots it
 * onto the order, so the marketing report can say which channel,
 * campaign or discount code produced the revenue.
 *
 * ## Consent
 *
 * The cookie exists only while the visitor's `consent.analytics` is
 * true, the same gate as the `visitor_sources` counters
 * (docs/ANALYTICS.md). Without it nothing is read, written or stored,
 * and a cookie left over from an earlier "yes" is deleted.
 *
 * Ad click identifiers (gclid, fbclid, ttclid, …) are advertising
 * identifiers, so their VALUES are kept only with `consent.marketing`.
 * With analytics consent alone, only the kind of click id is kept
 * (`click_id_type: "gclid"`), which is enough to tell paid from organic.
 * Consent is re-checked whenever the cookie is read, so withdrawing
 * marketing consent drops a stored click id before it reaches an order.
 *
 * ## What a touch holds
 *
 * The same bounded tokens `sources.ts` produces (the referrer reduced
 * to a host, utm values lower-cased and bucketed to "other" when they
 * are junk), the landing path without its query string, and the UTC
 * date. No full referring URL, no IP, no user agent. The cookie is
 * client-controlled, so every field is re-validated when it is read.
 */
import type { Cookies } from "@sveltejs/kit";
import {
  classifySource,
  normalizeLandingPath,
  normalizeToken,
  NONE,
  OTHER,
  referrerOrigin,
} from "./sources";

export const ATTRIBUTION_COOKIE = "kp_attr";
/** Attribution window: a touch older than this no longer counts. */
export const ATTRIBUTION_MAX_AGE_S = 60 * 60 * 24 * 30;

/**
 * Marketing channel. A superset of the visitor-sources channels: paid
 * traffic, email and affiliates are split out because that is what a
 * marketing report is for. `internal` never appears (internal
 * navigation is not a touch).
 */
export type AttributionChannel =
  | "direct"
  | "organic_search"
  | "paid_search"
  | "social"
  | "paid_social"
  | "email"
  | "affiliate"
  | "referral";

export const ATTRIBUTION_CHANNELS: readonly AttributionChannel[] = [
  "direct",
  "organic_search",
  "paid_search",
  "social",
  "paid_social",
  "email",
  "affiliate",
  "referral",
];

/** Click id query parameters, in priority order. */
export const CLICK_ID_PARAMS = [
  "gclid",
  "gbraid",
  "wbraid",
  "fbclid",
  "ttclid",
  "msclkid",
] as const;
export type ClickIdType = (typeof CLICK_ID_PARAMS)[number];

const CLICK_ID_VALUE = /^[A-Za-z0-9._~-]{1,200}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

export type AttributionTouch = {
  channel: AttributionChannel;
  source: string;
  medium: string;
  campaign: string;
  content: string;
  term: string;
  /** Referring host (no path, no query), or null for none. */
  referrer_host: string | null;
  landing_path: string;
  click_id_type: ClickIdType | null;
  /** Only with marketing consent. */
  click_id: string | null;
  /** UTC date, YYYY-MM-DD. */
  at: string;
};

export type AttributionCookie = {
  first_touch: AttributionTouch | null;
  last_touch: AttributionTouch | null;
};

/** The object stored on carts and orders, and sent in the order API. */
export type OrderAttribution = AttributionCookie & {
  /** Discount code applied at checkout (orders only). */
  discount_code: string | null;
  /** Article the shopper came from before entering the funnel. */
  referring_article_id: string | null;
};

export type ConsentFlags = { analytics: boolean; marketing: boolean };

const PAID_MEDIUMS = new Set([
  "cpc",
  "ppc",
  "paid",
  "paidsearch",
  "paid_search",
  "paid-search",
  "cpm",
  "cpv",
  "display",
  "paid_social",
  "paid-social",
  "paidsocial",
  "ads",
]);
const SOCIAL_SOURCES = new Set([
  "facebook",
  "instagram",
  "tiktok",
  "line",
  "twitter",
  "youtube",
  "linkedin",
  "pinterest",
  "threads",
  "reddit",
  "telegram",
]);

/**
 * Map a classified landing (plus any click id) to a marketing channel.
 * Rules, first match wins:
 *   gclid / gbraid / wbraid / msclkid       → paid_search
 *   ttclid                                  → paid_social
 *   utm_medium email / newsletter           → email
 *   utm_medium affiliate / kol / influencer → affiliate
 *   paid utm_medium (cpc, paid_social, …)   → paid_social for social
 *                                             sources, else paid_search
 *   otherwise the visitor-sources channel (internal → referral)
 */
export function marketingChannel(
  base: { channel: string; source: string; medium: string },
  clickIdType: ClickIdType | null,
): AttributionChannel {
  if (
    clickIdType === "gclid" ||
    clickIdType === "gbraid" ||
    clickIdType === "wbraid" ||
    clickIdType === "msclkid"
  ) {
    return "paid_search";
  }
  if (clickIdType === "ttclid") return "paid_social";
  const medium = base.medium;
  if (medium === "email" || medium === "newsletter" || medium === "e-mail") {
    return "email";
  }
  if (
    medium === "affiliate" ||
    medium === "kol" ||
    medium === "influencer" ||
    medium === "partner"
  ) {
    return "affiliate";
  }
  const social = base.channel === "social" || SOCIAL_SOURCES.has(base.source);
  if (PAID_MEDIUMS.has(medium)) return social ? "paid_social" : "paid_search";
  if (base.channel === "organic_search") return "organic_search";
  if (social) return "social";
  if (base.channel === "direct") return "direct";
  return "referral";
}

function firstClickId(
  params: URLSearchParams,
): { type: ClickIdType; value: string | null } | null {
  for (const type of CLICK_ID_PARAMS) {
    const raw = params.get(type);
    if (raw == null || raw.trim() === "") continue;
    const v = raw.trim();
    return { type, value: CLICK_ID_VALUE.test(v) ? v : null };
  }
  return null;
}

function hasUtm(params: URLSearchParams): boolean {
  for (const k of ["utm_source", "utm_medium", "utm_campaign"]) {
    const v = params.get(k);
    if (v != null && v.trim() !== "") return true;
  }
  return false;
}

export type TouchInput = {
  path: string;
  params: URLSearchParams;
  referrer: string | null | undefined;
  selfHost: string;
  consent: ConsentFlags;
  now?: Date;
};

/**
 * The touch a request represents, or null when it isn't one: no
 * analytics consent, or an internal navigation with no tagging.
 * A direct arrival (no referrer, no tags) IS returned, as channel
 * `direct`; {@link mergeTouch} decides whether it may count.
 */
export function touchFromRequest(input: TouchInput): AttributionTouch | null {
  if (!input.consent.analytics) return null;
  const click = firstClickId(input.params);
  const tagged = hasUtm(input.params) || click !== null;
  const c = classifySource({
    path: input.path,
    referrer: input.referrer,
    params: input.params,
    selfHost: input.selfHost,
  });
  if (c.channel === "internal" && !tagged) return null;
  const ref = referrerOrigin(input.referrer);
  const selfHost = input.selfHost.toLowerCase().replace(/^www\./, "");
  const external =
    ref && ref.host !== selfHost && !ref.host.endsWith(`.${selfHost}`);
  const source = c.source === "internal" ? (click?.type ?? OTHER) : c.source;
  return {
    channel: marketingChannel(
      { channel: c.channel, source, medium: c.medium },
      click?.type ?? null,
    ),
    source,
    medium: c.medium === "internal" ? NONE : c.medium,
    campaign: c.campaign,
    content: normalizeToken(input.params.get("utm_content"), NONE),
    term: normalizeToken(input.params.get("utm_term"), NONE),
    referrer_host: external ? normalizeToken(ref.host, OTHER) : null,
    landing_path: c.path,
    click_id_type: click?.type ?? null,
    click_id: input.consent.marketing ? (click?.value ?? null) : null,
    at: (input.now ?? new Date()).toISOString().slice(0, 10),
  };
}

function sameTouch(a: AttributionTouch, b: AttributionTouch): boolean {
  return (
    a.channel === b.channel &&
    a.source === b.source &&
    a.medium === b.medium &&
    a.campaign === b.campaign &&
    a.content === b.content &&
    a.term === b.term &&
    a.referrer_host === b.referrer_host &&
    a.landing_path === b.landing_path &&
    a.click_id_type === b.click_id_type &&
    a.click_id === b.click_id
  );
}

/**
 * Fold a new touch into the stored pair. The first touch is set once.
 * The last touch moves on every non-direct touch ("last non-direct
 * click"); a direct visit only counts when nothing is stored yet.
 * Returns null when nothing changed, so callers skip the cookie write.
 */
export function mergeTouch(
  current: AttributionCookie | null,
  touch: AttributionTouch,
): AttributionCookie | null {
  if (!current?.first_touch) {
    return { first_touch: touch, last_touch: touch };
  }
  if (touch.channel === "direct") return null;
  if (current.last_touch && sameTouch(current.last_touch, touch)) return null;
  return { first_touch: current.first_touch, last_touch: touch };
}

// ─── Validation of stored values ────────────────────────────

function cleanTouch(
  raw: unknown,
  consent: ConsentFlags,
): AttributionTouch | null {
  if (!raw || typeof raw !== "object") return null;
  const t = raw as Record<string, unknown>;
  const str = (k: string) =>
    typeof t[k] === "string" ? (t[k] as string) : null;
  const channel = str("channel");
  if (
    !channel ||
    !ATTRIBUTION_CHANNELS.includes(channel as AttributionChannel)
  ) {
    return null;
  }
  const at = str("at");
  if (!at || !DATE.test(at)) return null;
  const path = str("landing_path");
  const clickType = str("click_id_type");
  const clickId = str("click_id");
  const validType = CLICK_ID_PARAMS.includes(clickType as ClickIdType)
    ? (clickType as ClickIdType)
    : null;
  const host = str("referrer_host");
  return {
    channel: channel as AttributionChannel,
    source: normalizeToken(str("source"), NONE),
    medium: normalizeToken(str("medium"), NONE),
    campaign: normalizeToken(str("campaign"), NONE),
    content: normalizeToken(str("content"), NONE),
    term: normalizeToken(str("term"), NONE),
    referrer_host: host ? normalizeToken(host, OTHER) : null,
    landing_path: path?.startsWith("/") ? normalizeLandingPath(path) : "/",
    click_id_type: validType,
    click_id:
      consent.marketing && validType && clickId && CLICK_ID_VALUE.test(clickId)
        ? clickId
        : null,
    at,
  };
}

/** Parse and re-validate a stored pair under the current consent. */
export function parseAttribution(
  raw: string | null | undefined,
  consent: ConsentFlags,
): AttributionCookie | null {
  if (!raw || !consent.analytics) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    const first = cleanTouch(v.first_touch, consent);
    if (!first) return null;
    return {
      first_touch: first,
      last_touch: cleanTouch(v.last_touch, consent) ?? first,
    };
  } catch {
    return null;
  }
}

/** Parse a stored cart/order attribution object (the DB column). */
export function parseOrderAttribution(
  raw: string | null | undefined,
): OrderAttribution | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Record<string, unknown>;
    // Stored values were validated on the way in; keep click ids as
    // they were captured (consent at checkout time decided that).
    const keep = { analytics: true, marketing: true };
    const str = (k: string) =>
      typeof v[k] === "string" ? (v[k] as string) : null;
    return {
      first_touch: cleanTouch(v.first_touch, keep),
      last_touch: cleanTouch(v.last_touch, keep),
      discount_code: str("discount_code"),
      referring_article_id: str("referring_article_id"),
    };
  } catch {
    return null;
  }
}

// ─── Cookie I/O ─────────────────────────────────────────────

function cookieOptions(url: URL) {
  return {
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: url.protocol === "https:",
    maxAge: ATTRIBUTION_MAX_AGE_S,
  };
}

/** Current attribution from the cookie, under the given consent. */
export function readAttributionCookie(
  cookies: Cookies,
  consent: ConsentFlags,
): AttributionCookie | null {
  return parseAttribution(cookies.get(ATTRIBUTION_COOKIE), consent);
}

/**
 * Record a touch for this request: write the cookie when the pair
 * changed, delete it when analytics consent is absent. Must run before
 * the response is built (cookies.set throws after resolve()).
 */
export function recordTouch(
  cookies: Cookies,
  url: URL,
  input: Omit<TouchInput, "path" | "params" | "selfHost"> &
    Partial<Pick<TouchInput, "path" | "params" | "selfHost">>,
): AttributionCookie | null {
  const existingRaw = cookies.get(ATTRIBUTION_COOKIE);
  if (!input.consent.analytics) {
    if (existingRaw) cookies.delete(ATTRIBUTION_COOKIE, { path: "/" });
    return null;
  }
  const touch = touchFromRequest({
    path: input.path ?? url.pathname,
    params: input.params ?? url.searchParams,
    referrer: input.referrer,
    selfHost: input.selfHost ?? url.hostname,
    consent: input.consent,
    now: input.now,
  });
  const current = parseAttribution(existingRaw, input.consent);
  const next = touch ? mergeTouch(current, touch) : null;
  if (next) {
    cookies.set(ATTRIBUTION_COOKIE, JSON.stringify(next), cookieOptions(url));
    return next;
  }
  if (current && existingRaw !== JSON.stringify(current)) {
    // Re-validation changed the stored pair (a click id dropped after
    // marketing consent was withdrawn, a junk field): store the clean one.
    cookies.set(
      ATTRIBUTION_COOKIE,
      JSON.stringify(current),
      cookieOptions(url),
    );
  } else if (!current && existingRaw) {
    cookies.delete(ATTRIBUTION_COOKIE, { path: "/" });
  }
  return current;
}
