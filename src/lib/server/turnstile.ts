/**
 * Optional Cloudflare Turnstile verification for public form posts.
 *
 * Off unless the deployment sets the `TURNSTILE_SECRET_KEY` secret. When
 * it is set, POST /api/forms/[key] requires the widget's token in the
 * `cf-turnstile-response` field (the name the widget uses by default)
 * and checks it with Cloudflare's siteverify API before anything is
 * stored. Set `TURNSTILE_SITE_KEY` too when the widget is rendered on
 * this Worker's own pages: it adds the widget's origins to the CSP.
 *
 * Fails closed: with a secret configured, a missing token, a rejected
 * token or an unreachable siteverify all refuse the submission. An
 * operator who enabled a bot check expects it to hold during an outage
 * rather than wave everything through.
 */

export const TURNSTILE_FIELD = "cf-turnstile-response";
export const TURNSTILE_VERIFY_URL =
  "https://challenges.cloudflare.com/turnstile/v0/siteverify";
/** Turnstile tokens are at most 2048 characters. */
const MAX_TOKEN_LENGTH = 2048;

export type TurnstileResult =
  { ok: true } | { ok: false; reason: "missing" | "invalid" | "unavailable" };

export async function verifyTurnstile(
  secret: string,
  token: unknown,
  remoteIp?: string,
  fetchImpl: typeof fetch = fetch,
): Promise<TurnstileResult> {
  if (typeof token !== "string" || token.length === 0) {
    return { ok: false, reason: "missing" };
  }
  if (token.length > MAX_TOKEN_LENGTH) return { ok: false, reason: "invalid" };
  const body = new FormData();
  body.append("secret", secret);
  body.append("response", token);
  if (remoteIp) body.append("remoteip", remoteIp);
  try {
    const res = await fetchImpl(TURNSTILE_VERIFY_URL, {
      method: "POST",
      body,
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const out = (await res.json()) as { success?: unknown };
    return out.success === true
      ? { ok: true }
      : { ok: false, reason: "invalid" };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}
