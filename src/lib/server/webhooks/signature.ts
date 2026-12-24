/**
 * Webhook signatures, version 2 (timestamped).
 *
 * Header value: `t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<body>")>`
 *
 * - The HMAC key is the secret's UTF-8 bytes, exactly as stored.
 * - The signed message is the decimal timestamp, a literal ".", then the
 *   RAW request body bytes, exactly as sent.
 * - Receivers recompute over the raw body, compare in constant time, and
 *   reject a timestamp more than `DEFAULT_TOLERANCE_SECONDS` from their
 *   own clock. That window is what stops a captured request from being
 *   replayed later; dedupe on the event id covers replays inside it.
 * - Several `v1=` entries may appear (e.g. while a secret is rotated);
 *   a match on any one of them is enough.
 *
 * This is the same scheme Stripe and Tonbab use, so one verifier works
 * for both directions: Khao Pad sends it as `Khaopad-Signature` on
 * outbound webhooks and accepts it as `Tonbab-Signature` on
 * /api/sync/tonbab.
 */

export const DEFAULT_TOLERANCE_SECONDS = 300;

/** Outbound header name for v2 signatures on Khao Pad webhooks. */
export const KHAOPAD_SIGNATURE_HEADER = "Khaopad-Signature";

const encoder = new TextEncoder();

export async function hmacSha256Hex(
  secret: string,
  message: string,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", key, encoder.encode(message));
  return Array.from(new Uint8Array(sig), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

/** Build a v2 signature header value for `body`, signed at time `t`. */
export async function signatureHeaderV2(
  secret: string,
  body: string,
  t: number = Math.floor(Date.now() / 1000),
): Promise<string> {
  return `t=${t},v1=${await hmacSha256Hex(secret, `${t}.${body}`)}`;
}

export type ParsedSignatureV2 = { t: number; v1: string[] };

/**
 * Parse `t=…,v1=…[,v1=…]`. Unknown keys (future schemes) are ignored.
 * Returns null when there is no usable timestamp or no v1 entry.
 */
export function parseSignatureHeaderV2(
  header: string | null | undefined,
): ParsedSignatureV2 | null {
  if (!header) return null;
  let t: number | null = null;
  const v1: string[] = [];
  for (const part of header.split(",")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    const key = part.slice(0, eq).trim();
    const value = part.slice(eq + 1).trim();
    if (key === "t") {
      if (!/^\d{1,12}$/.test(value)) return null;
      t = Number(value);
    } else if (key === "v1" && /^[0-9a-f]{64}$/i.test(value)) {
      v1.push(value.toLowerCase());
    }
  }
  if (t === null || v1.length === 0) return null;
  return { t, v1 };
}

export type SignatureV2Result =
  | { ok: true; t: number }
  | {
      ok: false;
      code:
        | "MISSING_SIGNATURE"
        | "MALFORMED_SIGNATURE"
        | "STALE_SIGNATURE"
        | "INVALID_SIGNATURE";
    };

function timingSafeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/**
 * Verify a v2 signature header against the raw body.
 *
 * `now` and `toleranceSeconds` are injectable for tests. The tolerance
 * applies in both directions, so a sender whose clock runs ahead is
 * treated the same as one running behind.
 */
export async function verifySignatureV2(
  secret: string,
  rawBody: string,
  header: string | null | undefined,
  options: { toleranceSeconds?: number; now?: number } = {},
): Promise<SignatureV2Result> {
  if (!header || !header.trim())
    return { ok: false, code: "MISSING_SIGNATURE" };
  const parsed = parseSignatureHeaderV2(header);
  if (!parsed) return { ok: false, code: "MALFORMED_SIGNATURE" };
  const tolerance = options.toleranceSeconds ?? DEFAULT_TOLERANCE_SECONDS;
  const now = options.now ?? Math.floor(Date.now() / 1000);
  if (Math.abs(now - parsed.t) > tolerance) {
    return { ok: false, code: "STALE_SIGNATURE" };
  }
  const expected = await hmacSha256Hex(secret, `${parsed.t}.${rawBody}`);
  // Check every candidate without short-circuiting on the first match,
  // so timing does not reveal which entry matched.
  let matched = false;
  for (const candidate of parsed.v1) {
    if (timingSafeEqualHex(expected, candidate)) matched = true;
  }
  return matched
    ? { ok: true, t: parsed.t }
    : { ok: false, code: "INVALID_SIGNATURE" };
}
