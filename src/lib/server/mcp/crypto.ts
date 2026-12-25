/**
 * Small Web Crypto helpers for the OAuth server. Workers and Node 20+
 * both expose `crypto.subtle` and `crypto.getRandomValues`.
 */

const enc = new TextEncoder();

export function base64url(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(value));
  return [...new Uint8Array(digest)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/** A random opaque token with a readable prefix, e.g. `kp_oat_…`. */
export function randomToken(prefix: string, bytes = 32): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return `${prefix}${base64url(buf)}`;
}

/**
 * PKCE S256: BASE64URL(SHA256(ASCII(code_verifier))) == code_challenge.
 * The verifier must be 43–128 chars of the RFC 7636 unreserved set.
 */
export async function verifyPkceS256(
  verifier: string,
  challenge: string,
): Promise<boolean> {
  if (!/^[A-Za-z0-9\-._~]{43,128}$/.test(verifier)) return false;
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(verifier));
  return timingSafeEqual(base64url(new Uint8Array(digest)), challenge);
}

/** Constant-time string comparison (length leak is acceptable). */
export function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}
