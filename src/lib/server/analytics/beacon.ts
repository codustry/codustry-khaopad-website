/**
 * Input limits for the public analytics beacon (POST /api/analytics/track).
 *
 * The endpoint takes anonymous writes into D1, so everything it accepts
 * is bounded here:
 *
 *  - the body is capped at MAX_BEACON_BYTES, checked on Content-Length
 *    AND while reading (the header can be absent or wrong);
 *  - only events a browser legitimately sends are accepted. Events the
 *    server records itself (purchase, refund, subscribe, form_submit,
 *    comment_submit) are refused, so a forged beacon cannot insert a
 *    purchase row into the revenue funnel;
 *  - properties are cut to that event's catalog keys, scalar values
 *    only, strings truncated.
 *
 * Kept free of SvelteKit imports so it unit-tests in plain vitest.
 */
import type {
  CanonicalEventName,
  EventProperties,
} from "$lib/analytics/events";

/** Largest beacon body read, in bytes. Real beacons are ~100 bytes. */
export const MAX_BEACON_BYTES = 4 * 1024;

/** Longest string value stored per property. */
export const MAX_PROPERTY_STRING = 200;

type KeysOf<N extends CanonicalEventName> = readonly Extract<
  keyof EventProperties<N>,
  string
>[];

/**
 * Property keys a browser may send, per event, typed against the
 * catalog (renaming a property in `$lib/analytics/events` fails the
 * build here). `null` marks a server-only event.
 */
export const BEACON_PROPERTIES: {
  [N in CanonicalEventName]: KeysOf<N> | null;
} = {
  page_view: ["title", "articleId", "productId", "categoryId"],
  article_read: ["articleId", "readTimeMs", "scrollPct"],
  search: ["query", "resultsCount"],
  cta_click: ["ctaId", "ctaLabel", "destination"],
  product_view: ["productId", "variantId", "priceSatang"],
  add_to_cart: ["productId", "variantId", "quantity", "priceSatang"],
  remove_from_cart: ["productId", "variantId", "quantity"],
  begin_checkout: ["cartId", "itemCount", "subtotalSatang"],
  add_payment_info: ["cartId", "method"],
  purchase: null,
  refund: null,
  subscribe: null,
  form_submit: null,
  comment_submit: null,
};

export type BeaconResult =
  | { ok: true; name: CanonicalEventName; properties: Record<string, unknown> }
  | { ok: false; status: number; code: string };

/**
 * Read at most `max` bytes of the body as text. Null when the body is
 * larger (by header or by actual length); reading stops at the cap.
 */
export async function readCappedText(
  request: Request,
  max = MAX_BEACON_BYTES,
): Promise<string | null> {
  const declared = request.headers.get("content-length");
  if (declared !== null && !(Number(declared) <= max)) return null;
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel().catch(() => {});
      return null;
    }
    chunks.push(value);
  }
  const buf = new Uint8Array(total);
  let at = 0;
  for (const c of chunks) {
    buf.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(buf);
}

/** Keep only the event's catalog keys with scalar values; truncate strings. */
export function cleanProperties(
  name: CanonicalEventName,
  raw: unknown,
): Record<string, unknown> {
  const allowed = BEACON_PROPERTIES[name] ?? [];
  const src =
    raw && typeof raw === "object" && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const out: Record<string, unknown> = {};
  for (const key of allowed) {
    if (!Object.hasOwn(src, key)) continue;
    const v = src[key];
    if (typeof v === "string") out[key] = v.slice(0, MAX_PROPERTY_STRING);
    else if (typeof v === "number" && Number.isFinite(v)) out[key] = v;
    else if (typeof v === "boolean") out[key] = v;
  }
  return out;
}

/** Validate a beacon body end to end (size, JSON, event, keys). */
export async function parseBeacon(request: Request): Promise<BeaconResult> {
  const text = await readCappedText(request).catch(() => null);
  if (text === null) return { ok: false, status: 413, code: "TOO_LARGE" };
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, status: 400, code: "INVALID_JSON" };
  }
  const b = (body && typeof body === "object" ? body : {}) as {
    name?: unknown;
    properties?: unknown;
  };
  const name = typeof b.name === "string" ? b.name : "";
  if (!name) return { ok: false, status: 400, code: "MISSING_NAME" };
  if (
    !Object.hasOwn(BEACON_PROPERTIES, name) ||
    BEACON_PROPERTIES[name as CanonicalEventName] === null
  ) {
    return { ok: false, status: 400, code: "UNKNOWN_EVENT" };
  }
  const event = name as CanonicalEventName;
  return {
    ok: true,
    name: event,
    properties: cleanProperties(event, b.properties),
  };
}
