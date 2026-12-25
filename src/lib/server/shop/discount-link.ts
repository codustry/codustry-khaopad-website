/**
 * Storefront discount codes: shopper-entered codes and shareable links.
 *
 * - `?discount=CODE` on any storefront page, or `/discount/CODE`, stores
 *   the code in a short-lived cookie and redirects to the clean URL. The
 *   URL carrying the code never renders a page, so it is never cached
 *   and the code never ends up in analytics or a shared cache entry.
 * - The cart and checkout loaders move a pending code onto the cart
 *   (`applyPendingDiscount`) and report the applied code with its current
 *   value (`appliedDiscount`), plus an automatic discount when it beats
 *   the code (`winningAutomaticDiscount`), so the page total matches what
 *   checkout/start charges. checkout/start stays the authority: it
 *   re-validates the cart's code against the real shipping quote.
 */
import type { Cookies, Handle } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import {
  evaluateAutomaticDiscounts,
  validateDiscount,
} from "$plugins/shop/discount-service";
import { shopCarts } from "$plugins/shop/schema-cart";
import type { AppliedDiscount, AutomaticDiscount } from "$lib/shop/discount";
import {
  SHOP_RATE_LIMITS,
  hitRateLimit,
  isRateLimited,
  type DiscountThrottle,
} from "./rate-limit";

export type { AppliedDiscount, AutomaticDiscount };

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
 *
 * The cookie is client-controlled, so it is a second way to ask "is this
 * code valid?". With `throttle` it shares POST /api/shop/cart/discount's
 * per-IP failure budget: rejected codes count, and once the client is over
 * the limit no cookie code is validated (it keeps waiting until the window
 * passes). SUBTOTAL_TOO_LOW is not counted: only a real code can produce
 * it, and the cart re-checks a waiting code on every load, so counting it
 * would lock out a genuine shopper who is still filling the basket.
 */
export async function applyPendingDiscount(
  db: D1Database,
  cookies: Cookies,
  cart: CartRow,
  subtotalSatang: number,
  user: Shopper,
  throttle?: DiscountThrottle,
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
  if (
    throttle &&
    (await isRateLimited(
      throttle.store,
      SHOP_RATE_LIMITS.discountFailures,
      throttle.ip,
    ))
  ) {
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
    // The code the shopper was sent (a personal code's own text), never
    // the promotion's code: for a unique-code promotion that is a SET-
    // sentinel that can't be redeemed, so the next validation would fail.
    await drizzle(db)
      .update(shopCarts)
      .set({ discountCode: outcome.code })
      .where(eq(shopCarts.id, cart.id));
    cart.discountCode = outcome.code;
    cookies.delete(DISCOUNT_COOKIE, { path: "/" });
  } else if (outcome.reason !== "SUBTOTAL_TOO_LOW") {
    if (throttle) {
      await hitRateLimit(
        throttle.store,
        SHOP_RATE_LIMITS.discountFailures,
        throttle.ip,
      );
    }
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
        // The typed code, not a unique-code promotion's SET- sentinel.
        code: outcome.code,
        ok: true,
        amountSatang: outcome.amountSatang,
        freeShipping: outcome.freeShipping,
      }
    : { code: cart.discountCode, ok: false, reason: outcome.reason };
}

/**
 * The best automatic discount, but only when it beats the cart's code:
 * checkout/start gives the order ONE discount, the typed code or the best
 * automatic, whichever is worth more (tie to the code). Evaluated with
 * shipping 0 like `appliedDiscount`; the page adds the shipping line.
 */
export async function winningAutomaticDiscount(
  db: D1Database,
  code: AppliedDiscount | null,
  subtotalSatang: number,
  user: Shopper,
): Promise<AutomaticDiscount | null> {
  const auto = await evaluateAutomaticDiscounts(db, {
    subtotalSatang,
    shippingSatang: 0,
    userId: user?.id ?? null,
    userEmail: user?.email ?? null,
  });
  if (!auto) return null;
  // chooseBestDiscount's rule: the code wins ties.
  if (code?.ok && code.amountSatang >= auto.amountSatang) return null;
  return {
    amountSatang: auto.amountSatang,
    freeShipping: auto.freeShipping,
  };
}

/** What the page charges for goods: the subtotal minus the winning discount. */
export function discountedSubtotal(
  subtotalSatang: number,
  code: AppliedDiscount | null,
  automatic: AutomaticDiscount | null,
): number {
  const off = automatic
    ? automatic.amountSatang
    : code?.ok
      ? code.amountSatang
      : 0;
  return subtotalSatang - off;
}
