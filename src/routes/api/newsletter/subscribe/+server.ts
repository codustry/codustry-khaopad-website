import { error, json } from "@sveltejs/kit";
import { logAudit } from "$lib/server/audit";
import {
  buildConfirmEmail,
  isProviderConfigured,
  readNewsletterConfig,
  sendEmail,
} from "$lib/server/newsletter";
import { resolveOrigin } from "$lib/seo";
import { hashIp, requestIpHash } from "$lib/server/forms";
import { isValidEmail } from "$lib/email";
import { claimThrottleSlot } from "$lib/server/throttle";
import type { Locale } from "$lib/server/content/types";
import type { RequestHandler } from "./$types";

/**
 * POST /api/newsletter/subscribe
 *
 * Public subscribe endpoint (v2.0b).
 *
 * Body: form-data with `email` (required) and `locale` (optional,
 * defaults to "en"). Honeypot field `_hp` (must be empty).
 *
 * Behavior:
 *   - If a Resend provider is configured: row is created with
 *     confirmedAt=null AND a confirmation email is sent. The
 *     subscriber is "active" only after they click the link.
 *   - If no provider AND `allowSingleOptIn` is explicitly true:
 *     row is created with confirmedAt=now (immediately active).
 *   - If no provider AND `allowSingleOptIn` is false or unset:
 *     return 503 with a clear message — the public endpoint exists
 *     but the operator hasn't enabled signups. (Unset used to mean
 *     single opt-in, which let anyone add any address unconfirmed.)
 *
 * Rate limits (429), keyed on the requester's keyed IP hash:
 *   - the AUTH_RATE_LIMITER binding when bound (per colo, short burst);
 *   - a durable D1 window: NEWSLETTER_IP_WINDOW attempts per hour.
 * And at most one confirmation email per address per
 * NEWSLETTER_CONFIRM_WINDOW, so the endpoint can't be used to flood a
 * mailbox; a throttled resend still answers 200 (no enumeration).
 *
 * Returns 200 with `{ ok: true, mode: 'double-opt-in' | 'single-opt-in' }`
 * on success (intentionally vague so spam bots can't probe whether
 * an email already existed).
 */
/** Durable per-IP budget: 10 subscribe attempts per hour. */
const NEWSLETTER_IP_WINDOW = { max: 10, windowMs: 60 * 60 * 1000 };
/** One confirmation email per address per 15 minutes. */
const NEWSLETTER_CONFIRM_WINDOW = { max: 1, windowMs: 15 * 60 * 1000 };

export const POST: RequestHandler = async ({
  request,
  url,
  locals,
  platform,
  getClientAddress,
}) => {
  const settings = await locals.content.getSettings().catch(() => null);
  const cfg = settings ? readNewsletterConfig(settings) : {};
  const providerOn = isProviderConfigured(cfg);
  const singleOptIn = !providerOn && cfg.allowSingleOptIn === true;
  if (!providerOn && !singleOptIn) {
    throw error(503, "Newsletter signups are not enabled.");
  }

  let payload: Record<string, FormDataEntryValue>;
  try {
    const fd = await request.formData();
    payload = Object.fromEntries(fd.entries());
  } catch {
    throw error(400, "Could not parse body");
  }

  // Honeypot
  const hp = payload._hp;
  if (typeof hp === "string" && hp.trim() !== "") {
    // Pretend success so bots learn nothing.
    return json({ ok: true, mode: "honeypot" }, { status: 200 });
  }

  const emailRaw = String(payload.email ?? "")
    .trim()
    .toLowerCase();
  const locale =
    (String(payload.locale ?? "en") as Locale) === "th" ? "th" : "en";

  if (!emailRaw || !isValidEmail(emailRaw)) {
    throw error(400, "Email is required.");
  }

  // Per-IP rate limits. The key is the keyed IP hash, so the raw
  // address never leaves this function.
  const secret = platform?.env?.BETTER_AUTH_SECRET;
  const ipHash = await requestIpHash(getClientAddress, secret);
  const db = platform?.env?.DB;
  if (ipHash) {
    const limiter = platform?.env?.AUTH_RATE_LIMITER;
    if (limiter) {
      // Fails open on a binding hiccup, like the auth guard.
      const { success } = await limiter
        .limit({ key: `newsletter|${ipHash}` })
        .catch(() => ({ success: true }));
      if (!success) throw error(429, "Too many attempts. Try again shortly.");
    }
    if (
      db &&
      !(await claimThrottleSlot(
        db,
        `newsletter-ip:${ipHash}`,
        NEWSLETTER_IP_WINDOW,
      ))
    ) {
      throw error(429, "Too many attempts. Try again later.");
    }
  }

  // Idempotency: if the email already exists, just resend the
  // confirmation (provider on) or return success (provider off).
  // Returning success for an already-confirmed subscriber prevents
  // enumeration attacks.
  const existing = await locals.content.getSubscriberByEmail(emailRaw);
  let subscriber = existing;
  if (!existing) {
    subscriber = await locals.content.createSubscriber({
      email: emailRaw,
      locale,
      autoConfirm: singleOptIn,
    });
  }

  // Send confirm email when provider is on AND subscriber is pending,
  // at most once per address per window (keyed hash, not the address).
  const needsConfirm = providerOn && !!subscriber && !subscriber.confirmedAt;
  const mayEmail =
    needsConfirm &&
    (!db ||
      (await claimThrottleSlot(
        db,
        `newsletter-email:${await hashIp(emailRaw, secret)}`,
        NEWSLETTER_CONFIRM_WINDOW,
      )));
  if (subscriber && mayEmail) {
    const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
    const email = buildConfirmEmail({
      siteName: settings?.siteName ?? "Site",
      origin,
      token: subscriber.token,
      locale,
    });
    // Best-effort. If Resend rejects we still return success — the
    // operator can resend from /admin/subscribers.
    await sendEmail(cfg, {
      to: subscriber.email,
      subject: email.subject,
      html: email.html,
      text: email.text,
    });
  }

  if (platform?.env?.DB && subscriber) {
    await logAudit(
      platform.env.DB,
      null,
      "newsletter.subscribe",
      subscriber.id,
      {
        email: subscriber.email,
        mode: providerOn ? "double-opt-in" : "single-opt-in",
      },
    );
  }

  return json(
    {
      ok: true,
      mode: providerOn ? "double-opt-in" : "single-opt-in",
    },
    { status: 200 },
  );
};
