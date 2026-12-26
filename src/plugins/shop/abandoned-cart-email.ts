import { dbErrorMessage } from "$lib/db-error";
/**
 * Abandoned-checkout recovery email.
 *
 * OFF by default — set SHOP_ABANDONED_CART_EMAILS=on to enable. It is a
 * marketing-adjacent mail to an address captured at checkout, so the
 * operator opts in (and owns the consent wording on the checkout form).
 *
 * Sent by the sweep cron for checkouts that lapsed unpaid (see
 * CartService.listCartsForRecoveryEmail). The "Continue checkout" link
 * carries a restore TOKEN, never the cart's session id: an HMAC over
 * (cart id, expiry) keyed by BETTER_AUTH_SECRET, valid for
 * RESTORE_TOKEN_TTL_MS and single-use (CartService.restoreRecoveredCart
 * retires the source cart on first use). Following it opens the cart
 * page, which only OFFERS the restore: the items are copied into the
 * visitor's own cart when they press the button (a POST), so a mail
 * scanner that prefetches the link cannot use the token up. It grants no
 * access to the old cart, its session or any order.
 *
 * Every cart is emailed AT MOST ONCE — `recoveryEmailSentAt` is stamped
 * before sending. Silent no-op when Resend isn't configured.
 */
import type { ShopCartItemWithContext } from "./schema-cart";
import { formatSatang, type Satang } from "./money";

export type AbandonedCartInput = {
  cartId: string;
  email: string;
  items: ShopCartItemWithContext[];
  subtotalSatang: number;
};

export type ResendAbandonedEnv = {
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  PUBLIC_SITE_URL?: string;
  BETTER_AUTH_SECRET?: string;
  SHOP_ABANDONED_CART_EMAILS?: string;
};

/** Recovery mail is opt-in: SHOP_ABANDONED_CART_EMAILS=on. */
export function abandonedCartEmailsEnabled(env: {
  SHOP_ABANDONED_CART_EMAILS?: string;
}): boolean {
  const v = (env.SHOP_ABANDONED_CART_EMAILS ?? "").trim().toLowerCase();
  return v === "on" || v === "true" || v === "1";
}

/** How long a restore link stays valid. */
export const RESTORE_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

async function restoreMac(
  secret: string,
  cartId: string,
  expiresAt: number,
): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const mac = await crypto.subtle.sign(
    "HMAC",
    key,
    new TextEncoder().encode(`cart-restore:${cartId}:${expiresAt}`),
  );
  return btoa(String.fromCharCode(...new Uint8Array(mac)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

/** `<cartId>.<expiresAtMs>.<mac>` — what the recovery link carries. */
export async function signRestoreToken(
  secret: string,
  cartId: string,
  now: number = Date.now(),
): Promise<string> {
  const expiresAt = now + RESTORE_TOKEN_TTL_MS;
  return `${cartId}.${expiresAt}.${await restoreMac(secret, cartId, expiresAt)}`;
}

/** The cart id a valid, unexpired token names; null otherwise. */
export async function verifyRestoreToken(
  secret: string | undefined,
  token: string | null | undefined,
  now: number = Date.now(),
): Promise<string | null> {
  if (!secret || !token) return null;
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [cartId, expRaw, mac] = parts;
  const expiresAt = Number(expRaw);
  if (!cartId || !Number.isFinite(expiresAt) || expiresAt < now) return null;
  const expected = await restoreMac(secret, cartId, expiresAt);
  if (expected.length !== mac.length) return null;
  let diff = 0;
  for (let i = 0; i < mac.length; i++) {
    diff |= mac.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0 ? cartId : null;
}

function escape(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function buildResumeUrl(siteUrl: string, token: string): string {
  const url = new URL("/en/cart", siteUrl || "https://example.com");
  url.searchParams.set("restore", token);
  return url.toString();
}

function buildHtml(
  input: AbandonedCartInput,
  siteUrl: string,
  token: string,
): string {
  const itemRows = input.items
    .slice(0, 5) // cap to 5 in the email preview
    .map(
      (item) => `
        <tr>
          <td style="padding:8px 0;border-bottom:1px solid #eee;">
            <div style="font-weight:600;">${escape(item.productTitle)}</div>
            ${item.variantTitle ? `<div style="font-size:12px;color:#666;">${escape(item.variantTitle)}</div>` : ""}
            <div style="font-size:12px;color:#666;">Qty ${item.quantity}</div>
          </td>
          <td style="padding:8px 0;border-bottom:1px solid #eee;text-align:right;font-variant-numeric:tabular-nums;">
            ${formatSatang((item.currentPriceSatang * item.quantity) as Satang)}
          </td>
        </tr>`,
    )
    .join("");

  const moreItemsNote =
    input.items.length > 5
      ? `<p style="font-size:12px;color:#666;margin-top:8px;">+${input.items.length - 5} more items in your cart</p>`
      : "";

  const resumeUrl = buildResumeUrl(siteUrl, token);

  return `<!doctype html>
<html>
<body style="margin:0;padding:0;font-family:system-ui,-apple-system,sans-serif;background:#f7f7f7;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:32px 12px;">
      <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="max-width:600px;background:#fff;border-radius:8px;overflow:hidden;">
        <tr><td style="padding:24px 32px;">
          <h1 style="margin:0 0 4px;font-size:20px;">Still thinking it over?</h1>
          <p style="margin:0;color:#666;font-size:14px;">Your cart is waiting.</p>
        </td></tr>
        <tr><td style="padding:0 32px 24px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-size:14px;">
            ${itemRows}
            <tr>
              <td style="padding:12px 0 0;font-weight:600;">Subtotal</td>
              <td style="padding:12px 0 0;text-align:right;font-weight:600;font-variant-numeric:tabular-nums;">${formatSatang(input.subtotalSatang as Satang)}</td>
            </tr>
          </table>
          ${moreItemsNote}
        </td></tr>
        <tr><td style="padding:0 32px 32px;">
          <a href="${escape(resumeUrl)}" style="display:inline-block;background:#111;color:#fff;text-decoration:none;padding:12px 20px;border-radius:6px;font-size:14px;font-weight:600;">Continue checkout</a>
        </td></tr>
      </table>
      <p style="margin-top:16px;font-size:11px;color:#999;">
        Not you? You can safely ignore this email — the cart will
        clear itself in a few days.
      </p>
    </td></tr>
  </table>
</body>
</html>`;
}

/**
 * Resolve the Resend key: env first, then the encrypted secrets table.
 * Returns undefined without a DB binding, keeping this usable in tests.
 */
async function resolveAbandonedResendKey(
  env: ResendAbandonedEnv & { DB?: D1Database },
): Promise<string | undefined> {
  if (env.RESEND_API_KEY) return env.RESEND_API_KEY;
  if (!env.DB) return undefined;
  const { getSecret } = await import("$lib/server/secrets/service");
  return (
    (await getSecret(
      env as ResendAbandonedEnv & { DB: D1Database },
      "RESEND_API_KEY",
    )) ?? undefined
  );
}

/**
 * Send the recovery email via Resend. Returns true on success, false
 * (with console.warn) on any failure — never throws. Needs
 * BETTER_AUTH_SECRET to sign the restore link; without it, no mail.
 */
export async function sendAbandonedCartEmail(
  env: ResendAbandonedEnv,
  input: AbandonedCartInput,
): Promise<boolean> {
  // env-first, then the encrypted managed_secrets table so the key can be
  // set from /admin/settings/secrets. Silent no-op when unset.
  const apiKey = await resolveAbandonedResendKey(env);
  if (!apiKey || !env.RESEND_FROM || !env.BETTER_AUTH_SECRET) return false;
  if (input.items.length === 0) return false;
  const siteUrl = env.PUBLIC_SITE_URL ?? "";
  const token = await signRestoreToken(env.BETTER_AUTH_SECRET, input.cartId);
  const html = buildHtml(input, siteUrl, token);
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
      },
      body: JSON.stringify({
        from: env.RESEND_FROM,
        to: [input.email],
        subject: "Still thinking it over? Your cart is waiting.",
        html,
      }),
    });
    if (!res.ok) {
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.abandoned] Resend rejected recovery email for cart ${input.cartId}: ${res.status}`,
      );
      return false;
    }
    return true;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      `[shop.abandoned] recovery email for cart ${input.cartId} failed:`,
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    return false;
  }
}
