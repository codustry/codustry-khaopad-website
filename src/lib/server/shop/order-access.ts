/**
 * Who may see a customer order (#security, v4.5.1).
 *
 * Order numbers are sequential (KP-2026-00001, …00002), so holding one
 * proves nothing — and the order page shows the buyer's email, phone
 * and shipping address. Access needs ONE of:
 *
 *   1. Staff (admin+), who manage orders anyway.
 *   2. A signed-in customer who owns the order — by user id, or by a
 *      VERIFIED account email equal to the order's email.
 *   3. The order's email, as the receipt links (`?email=`) and the
 *      /lookup form provide — Shopify's guest-lookup model. Wrong
 *      emails are rate-limited per client IP (see `throttle`).
 *   4. This browser placed the order: checkout/start sets a signed
 *      cookie naming it, so a guest returning from the payment page
 *      lands on their own order without retyping their email. The HMAC
 *      (keyed by BETTER_AUTH_SECRET) stops anyone minting the cookie
 *      for an order number they guessed.
 *   5. A pay link staff sent (PR 8, "Copy pay link"): `?access=<token>`.
 *      The token is an HMAC of a DIFFERENT input than the cookie's
 *      (`order-paylink:` vs `order-access:`), so a leaked link can never be
 *      pasted in as the cookie. It only works while the order is still
 *      awaiting payment; the order page then sets the normal cookie and
 *      drops the token from the URL (see `payLinkAccess`). Once the order
 *      is paid, an old link proves nothing.
 *
 * Callers answer "no" with the same 404 as a missing order, so a
 * refusal never confirms that an order number exists.
 */
import type { Cookies } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import type { AuthUser } from "$lib/server/auth/types";
import { COD_PROVIDER } from "$plugins/shop/cod";
import {
  SHOP_RATE_LIMITS,
  hitRateLimit,
  isRateLimited,
  type OrderEmailThrottle,
} from "./rate-limit";

export const ORDER_ACCESS_COOKIE = "khaopad_order_access";
const MAX_ORDERS = 10;
const MAX_AGE_SECONDS = 60 * 60 * 24 * 90;

/** HMAC inputs, one per purpose, so one proof never doubles as another. */
const COOKIE_PURPOSE = "order-access";
const PAY_LINK_PURPOSE = "order-paylink";

/**
 * A pay link's `access` token (HMAC of `order-paylink:<number>`). Never
 * equal to the cookie's proof, so it is useless outside `payLinkAccess`,
 * which only honours it while the order awaits payment.
 */
export async function payLinkToken(
  secret: string,
  orderNumber: string,
): Promise<string> {
  return sign(secret, PAY_LINK_PURPOSE, orderNumber);
}

/** Constant-time comparison of two short ASCII strings. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

/** Is `token` this order's pay-link token? Never throws. */
export async function verifyPayLinkToken(
  secret: string | undefined,
  orderNumber: string,
  token: string | null | undefined,
): Promise<boolean> {
  if (!secret || !token || token.length > 64) return false;
  return sameString(token, await payLinkToken(secret, orderNumber));
}

/** Orders a pay link opens: still awaiting payment. */
export function payLinkUsable(order: { financialStatus: string }): boolean {
  return order.financialStatus === "pending";
}

/**
 * Orders staff are offered a pay link for: awaiting payment AND payable
 * online. Cash on delivery is paid to the courier, so its order page has
 * nothing to pay and a link would be a dead end.
 */
export function payLinkOffered(order: {
  financialStatus: string;
  providerName?: string | null;
}): boolean {
  return payLinkUsable(order) && order.providerName !== COD_PROVIDER;
}

/**
 * The pay link for an order: its page with the pay-link token. Staff send
 * it (admin "Copy pay link").
 */
export async function payLinkUrl(input: {
  origin: string;
  locale: string;
  orderNumber: string;
  secret: string;
}): Promise<string> {
  const token = await payLinkToken(input.secret, input.orderNumber);
  return `${input.origin}/${input.locale}/order/${encodeURIComponent(
    input.orderNumber,
  )}?access=${token}`;
}

async function sign(
  secret: string,
  purpose: string,
  orderNumber: string,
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
    new TextEncoder().encode(`${purpose}:${orderNumber}`),
  );
  // 128 bits of the MAC is ample for a cookie-sized proof.
  return btoa(String.fromCharCode(...new Uint8Array(mac).slice(0, 16)))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function readEntries(cookies: Cookies): string[] {
  return (cookies.get(ORDER_ACCESS_COOKIE) ?? "").split(",").filter(Boolean);
}

/** Remember that this browser placed `orderNumber`. */
export async function grantOrderAccess(
  cookies: Cookies,
  secret: string | undefined,
  orderNumber: string,
): Promise<void> {
  if (!secret) return;
  const entry = `${orderNumber}.${await sign(secret, COOKIE_PURPOSE, orderNumber)}`;
  const kept = readEntries(cookies).filter(
    (e) => !e.startsWith(`${orderNumber}.`),
  );
  cookies.set(
    ORDER_ACCESS_COOKIE,
    [entry, ...kept].slice(0, MAX_ORDERS).join(","),
    {
      path: "/",
      httpOnly: true,
      secure: true,
      // Lax, not Strict: the payment provider's redirect back to the order
      // page is a cross-site top-level GET and must carry the cookie.
      sameSite: "lax",
      maxAge: MAX_AGE_SECONDS,
    },
  );
}

/** Did this browser place `orderNumber`? Verified, never trusted. */
export async function browserPlacedOrder(
  cookies: Cookies,
  secret: string | undefined,
  orderNumber: string,
): Promise<boolean> {
  if (!secret) return false;
  const expected = `${orderNumber}.${await sign(secret, COOKIE_PURPOSE, orderNumber)}`;
  return readEntries(cookies).some((e) => e === expected);
}

const norm = (s: string | null | undefined) => (s ?? "").trim().toLowerCase();

/**
 * Order page arrival with `?access=`: when the token is right AND the
 * order still awaits payment, remember this browser (rule 4) and return
 * the same URL without the token, to redirect to. Otherwise null (the
 * page then applies the usual rules; a wrong token proves nothing).
 */
export async function payLinkAccess(input: {
  order: { orderNumber: string; financialStatus: string };
  url: URL;
  cookies: Cookies;
  secret: string | undefined;
}): Promise<string | null> {
  const token = input.url.searchParams.get("access");
  if (!token) return null;
  if (!payLinkUsable(input.order)) return null;
  if (
    !(await verifyPayLinkToken(input.secret, input.order.orderNumber, token))
  ) {
    return null;
  }
  await grantOrderAccess(input.cookies, input.secret, input.order.orderNumber);
  const clean = new URL(input.url);
  clean.searchParams.delete("access");
  return clean.pathname + clean.search;
}

export async function canViewOrder(input: {
  order: { orderNumber: string; email: string; userId: string | null };
  user: AuthUser | null | undefined;
  /** An email the requester presented (`?email=`, a form field). */
  email: string | null | undefined;
  cookies: Cookies;
  secret: string | undefined;
  /**
   * Throttle for the EMAIL proof (rule 3). Order numbers are sequential,
   * so with a known address a script could walk every order of that
   * customer. Wrong emails are counted per client IP; past the limit the
   * email proof is refused outright — even a correct one — until the
   * window passes. Staff, owners and the placing browser are unaffected.
   * Omit to skip throttling (tests, trusted callers).
   */
  throttle?: OrderEmailThrottle;
}): Promise<boolean> {
  const { order, user, email, cookies, secret, throttle } = input;
  const orderEmail = norm(order.email);
  if (user && hasRole(user, "admin")) return true;
  if (user && order.userId && order.userId === user.id) return true;
  if (user?.emailVerified && orderEmail && norm(user.email) === orderEmail) {
    return true;
  }
  if (await browserPlacedOrder(cookies, secret, order.orderNumber)) {
    return true;
  }
  if (!orderEmail || !norm(email)) return false;
  const rule = SHOP_RATE_LIMITS.orderEmailFailures;
  if (throttle && (await isRateLimited(throttle.store, rule, throttle.ip))) {
    return false;
  }
  if (norm(email) === orderEmail) return true;
  if (throttle) await hitRateLimit(throttle.store, rule, throttle.ip);
  return false;
}
