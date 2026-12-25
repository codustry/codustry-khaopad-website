/**
 * Storefront discount codes: shopper-entered codes and shareable links.
 *
 * - `?discount=CODE` on any storefront page, or `/discount/CODE`, stores
 *   the code in a short-lived cookie and redirects to the clean URL. The
 *   URL carrying the code never renders a page, so it is never cached
 *   and the code never ends up in analytics or a shared cache entry.
 * - The cart and checkout loaders move a pending code onto the cart
 *   (`applyPendingDiscount`) and report the applied code with its current
 *   value (`appliedDiscount`). checkout/start stays the authority: it
 *   re-validates the cart's code against the real shipping quote.
 */
import type { Cookies, Handle } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { validateDiscount } from "$plugins/shop/discount-service";
import { shopCarts } from "$plugins/shop/schema-cart";
import type { AppliedDiscount } from "$lib/shop/discount";

export type { AppliedDiscount };

export const DISCOUNT_COOKIE = "kp_discount";
const COOKIE_MAX_AGE = 60 * 60 * 24 * 7; // 7 days
const CODE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

/** A plausible discount code, trimmed; null for anything else. */
export function normalizeDiscountCode(
  raw: string | null | undefined,
): string | null {
  const code = String(raw ?? "").trim();
  return CODE_RE.test(code) ? code : null;
}

/**
 * Set-Cookie header value for a pending code. Callers that return their
 * own Response (a hook short-circuit, a redirect endpoint) must append it
 * themselves: cookies.set() only reaches responses built by resolve().
 */
export function pendingDiscountSetCookie(
  cookies: Cookies,
  code: string,
  url: URL,
): string {
  return cookies.serialize(DISCOUNT_COOKIE, code, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: url.protocol === "https:",
    maxAge: COOKIE_MAX_AGE,
  });
}

/** Only same-site relative paths; anything else falls back. */
export function safeRedirectPath(raw: string | null, fallback: string): string {
  if (
    !raw ||
    !raw.startsWith("/") ||
    raw.startsWith("//") ||
    raw.startsWith("/\\")
  ) {
    return fallback;
  }
  return raw;
}

/**
 * `?discount=CODE` on a storefront GET: remember the code, then redirect
 * to the same URL without the parameter.
 */
export const discountLinkHook: Handle = async ({ event, resolve }) => {
  const { url, request } = event;
  if (
    request.method !== "GET" ||
    !url.searchParams.has("discount") ||
    event.locals.surface === "admin" ||
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/admin")
  ) {
    return resolve(event);
  }
  const code = normalizeDiscountCode(url.searchParams.get("discount"));
  const clean = new URL(url);
  clean.searchParams.delete("discount");
  const headers = new Headers({
    location: clean.pathname + clean.search + clean.hash,
    "cache-control": "private, no-store",
  });
  if (code)
    headers.append(
      "set-cookie",
      pendingDiscountSetCookie(event.cookies, code, url),
    );
  return new Response(null, { status: 302, headers });
};

type CartRow = { id: string; discountCode: string | null };
type Shopper = { id: string; email: string } | null | undefined;

const isRealCode = (code: string | null): code is string =>
  !!code && !code.startsWith("attribution:");

/**
 * Move a code waiting in the cookie onto the cart, unless the cart already
 * carries a real code (an explicit choice wins over an old link). The
 * cookie is cleared once the code is applied or is definitely unusable;
 * a code that only needs a bigger basket (SUBTOTAL_TOO_LOW) keeps waiting.
 */
export async function applyPendingDiscount(
  db: D1Database,
  cookies: Cookies,
  cart: CartRow,
  subtotalSatang: number,
  user: Shopper,
): Promise<void> {
  const code = normalizeDiscountCode(cookies.get(DISCOUNT_COOKIE));
  if (!code) {
    if (cookies.get(DISCOUNT_COOKIE))
      cookies.delete(DISCOUNT_COOKIE, { path: "/" });
    return;
  }
  if (isRealCode(cart.discountCode)) {
    cookies.delete(DISCOUNT_COOKIE, { path: "/" });
    return;
  }
  const outcome = await validateDiscount(db, {
    code,
    subtotalSatang,
    shippingSatang: 0,
    userId: user?.id ?? null,
    userEmail: user?.email ?? null,
  });
  if (outcome.ok) {
    await drizzle(db)
      .update(shopCarts)
      .set({ discountCode: outcome.discount.code })
      .where(eq(shopCarts.id, cart.id));
    cart.discountCode = outcome.discount.code;
    cookies.delete(DISCOUNT_COOKIE, { path: "/" });
  } else if (outcome.reason !== "SUBTOTAL_TOO_LOW") {
    cookies.delete(DISCOUNT_COOKIE, { path: "/" });
  }
}

/** The cart's real code with its value for the current basket, or null. */
export async function appliedDiscount(
  db: D1Database,
  cart: CartRow,
  subtotalSatang: number,
  user: Shopper,
): Promise<AppliedDiscount | null> {
  if (!isRealCode(cart.discountCode)) return null;
  const outcome = await validateDiscount(db, {
    code: cart.discountCode,
    subtotalSatang,
    shippingSatang: 0,
    userId: user?.id ?? null,
    userEmail: user?.email ?? null,
  });
  return outcome.ok
    ? {
        code: outcome.discount.code,
        ok: true,
        amountSatang: outcome.amountSatang,
        freeShipping: outcome.freeShipping,
      }
    : { code: cart.discountCode, ok: false, reason: outcome.reason };
}
