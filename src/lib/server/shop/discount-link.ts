/**
 * Storefront discount codes: shopper-entered codes and shareable links.
 *
 * - `?discount=CODE` on any storefront page, or `/discount/CODE`, stores
 *   the code in a short-lived cookie and redirects to the clean URL. The
 *   URL carrying the code never renders a page, so it is never cached
 *   and the code never ends up in analytics or a shared cache entry.
 * - The cart and checkout loaders move a pending code onto the cart
 *   (`applyPendingDiscount`). The money they show comes from
 *   `quoteCart` (storefront-pricing.ts), the same promotions engine run
 *   checkout/start charges with.
 */
import type { Cookies, Handle } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { isShopEnabled } from "$lib/server/plugins/enabled";
import { shopCarts } from "$plugins/shop/schema-cart";
import { cartCodes, priceCart, withCartCode } from "$plugins/shop/pricing";
import {
  SHOP_RATE_LIMITS,
  hitRateLimit,
  isRateLimited,
  type DiscountThrottle,
} from "./rate-limit";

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
 * to the same URL without the parameter. Only while the shop plugin is on.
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
  // Shop plugin off: the parameter means nothing, so no cookie and no
  // redirect. Checked only for ?discount= requests, after the cheap
  // tests above, so ordinary page views pay nothing for it.
  if (!(await isShopEnabled(event.locals))) return resolve(event);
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

/** Reasons a link code keeps waiting for: the basket can still grow into it. */
const WAITING = new Set(["SUBTOTAL_TOO_LOW", "CONDITIONS_NOT_MET"]);
/** The code is good; another discount just saves more right now. */
const SUPERSEDED = new Set(["NOT_COMBINABLE", "BETTER_DISCOUNT_APPLIED"]);

/**
 * Move a code waiting in the cookie onto the cart, unless the cart already
 * carries a real code (an explicit choice wins over an old link). The
 * cookie is cleared once the code is applied or is definitely unusable;
 * a code that only needs a bigger or different basket (SUBTOTAL_TOO_LOW,
 * CONDITIONS_NOT_MET) keeps waiting.
 *
 * The code is checked by the promotions engine against the cart as it
 * is, so v1 codes, promotions v2 codes and personal codes behave alike.
 *
 * The cookie is client-controlled, so it is a second way to ask "is this
 * code valid?". With `throttle` it shares POST /api/shop/cart/discount's
 * per-IP failure budget: rejected codes count, and once the client is over
 * the limit no cookie code is validated (it keeps waiting until the window
 * passes). A waiting code is not counted: only a real code can produce
 * it, and the cart re-checks a waiting code on every load, so counting it
 * would lock out a genuine shopper who is still filling the basket.
 */
export async function applyPendingDiscount(
  db: D1Database,
  cookies: Cookies,
  cart: CartRow,
  user: Shopper,
  throttle?: DiscountThrottle,
): Promise<void> {
  const code = normalizeDiscountCode(cookies.get(DISCOUNT_COOKIE));
  if (!code) {
    if (cookies.get(DISCOUNT_COOKIE))
      cookies.delete(DISCOUNT_COOKIE, { path: "/" });
    return;
  }
  if (cartCodes(cart.discountCode).length > 0) {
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
  const priced = await priceCart(db, {
    cartId: cart.id,
    codes: [code],
    customer: { userId: user?.id ?? null, email: user?.email ?? null },
    shipping: null,
    tax: { enabled: false, ratePct: 0, pricesIncludeTax: true },
    reconcileGifts: false,
  });
  const status = priced.codes[0];
  if (status && (status.ok || SUPERSEDED.has(status.reason))) {
    // The code the shopper was sent (a personal code's own text), never
    // the promotion's code: for a unique-code promotion that is a SET-
    // sentinel that can't be redeemed.
    const stored = withCartCode(cart.discountCode, status.code);
    await drizzle(db)
      .update(shopCarts)
      .set({ discountCode: stored })
      .where(eq(shopCarts.id, cart.id));
    cart.discountCode = stored;
    cookies.delete(DISCOUNT_COOKIE, { path: "/" });
  } else if (!status || !WAITING.has(status.reason)) {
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
