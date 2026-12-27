/**
 * POST /api/shop/cart/discount — add a discount code to the current cart.
 * DELETE — remove one code (`{ code }`) or every code (no body).
 *
 * Body: { code: string, email?: string }
 * Returns: { ok: true, code, codes } on success (the code may be
 *          superseded by a better discount; the cart summary says so),
 *          { ok: false, code: <reason>, message } on failure.
 *
 * A cart carries up to three codes, space-separated in
 * shop_carts.discount_code; the promotions engine decides which of them
 * (and which automatic discounts) combine. The code is checked against
 * the cart as it is, by the same engine checkout/start charges with.
 *
 * A v3.4 `attribution:<articleId>` stash is replaced by the first code
 * (attribution is re-synced at checkout start from its own cookie).
 *
 * Server-side validation only. Client button state is UX polish, not
 * a security boundary.
 */
import { json } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { and, eq, sql } from "drizzle-orm";
import { CartService } from "$plugins/shop/cart-service";
import { ensureCartSession } from "$plugins/shop/cart-cookie";
import {
  cartCodes,
  priceCart,
  withCartCode,
  withoutCartCode,
} from "$plugins/shop/pricing";
import { shopCarts } from "$plugins/shop/schema-cart";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import {
  RATE_LIMITED_BODY,
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  isRateLimited,
  shopRateLimitsEnabled,
  rateLimitStore,
} from "$lib/server/shop/rate-limit";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const POST: RequestHandler = async ({
  request,
  platform,
  cookies,
  locals,
  url,
}) => {
  await requireShopEnabled(locals);
  const originGuard = requireSameOrigin(request, url);
  if (originGuard) return originGuard;

  const env = platform?.env;
  if (!env) {
    return json({ ok: false, code: "PLATFORM_NOT_READY" }, { status: 503 });
  }

  const body = (await request.json().catch(() => null)) as {
    code?: string;
    email?: string;
  } | null;
  const code = String(body?.code ?? "").trim();
  const email = String(body?.email ?? "").trim() || null;

  if (!code) {
    return json({ ok: false, code: "MISSING_CODE" }, { status: 400 });
  }
  if (code.length > 64) {
    return json({ ok: false, code: "CODE_TOO_LONG" }, { status: 400 });
  }

  // Rejected codes are counted per client: past the limit every code is
  // refused (even a valid one) until the window passes, so the distinct
  // NOT_FOUND / EXPIRED / MAX_* answers cannot be used to sweep the code
  // space.
  const limitOn = shopRateLimitsEnabled(env);
  const ip = clientIp(request);
  if (
    limitOn &&
    (await isRateLimited(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.discountFailures,
      ip,
    ))
  ) {
    return json(RATE_LIMITED_BODY, { status: 429 });
  }

  const sessionId = ensureCartSession(cookies);
  const cartSvc = new CartService(env.DB);
  const cart = await cartSvc.ensureCart({
    sessionId,
    userId: locals.user?.id ?? null,
  });
  const stored = withCartCode(cart.discountCode, code);
  if (stored === null) {
    return json(
      { ok: false, code: "MAX_CODES", message: "Up to 3 codes per order" },
      { status: 400 },
    );
  }
  const priced = await priceCart(env.DB, {
    cartId: cart.id,
    codes: cartCodes(stored),
    customer: {
      userId: locals.user?.id ?? null,
      email: email ?? locals.user?.email ?? null,
    },
    shipping: null,
    tax: { enabled: false, ratePct: 0, pricesIncludeTax: true },
    reconcileGifts: false,
  });
  const upper = code.toUpperCase();
  const status = priced.codes.find((c) => c.code === upper);
  const accepted =
    status &&
    (status.ok ||
      status.reason === "NOT_COMBINABLE" ||
      status.reason === "BETTER_DISCOUNT_APPLIED");

  if (!accepted) {
    if (limitOn) {
      await hitRateLimit(
        rateLimitStore(env),
        SHOP_RATE_LIMITS.discountFailures,
        ip,
      );
    }
    const reason = status && !status.ok ? status.reason : "NOT_FOUND";
    return json({ ok: false, code: reason, message: reason }, { status: 400 });
  }

  // Stash the canonical codes (upper-case, no prefix) on the cart: a
  // personal code's own text, never its promotion's sentinel. This wins
  // over a v3.4 `attribution:` stash; checkout/start re-syncs
  // attribution from its consent-gated cookie.
  await drizzle(env.DB)
    .update(shopCarts)
    .set({ discountCode: stored })
    .where(eq(shopCarts.id, cart.id));

  return json({
    ok: true,
    code: upper,
    codes: cartCodes(stored),
    superseded: !status.ok,
  });
};

/** DELETE /api/shop/cart/discount — remove `{ code }`, or every code. */
export const DELETE: RequestHandler = async ({
  request,
  platform,
  cookies,
  locals,
  url,
}) => {
  await requireShopEnabled(locals);
  const originGuard = requireSameOrigin(request, url);
  if (originGuard) return originGuard;

  const env = platform?.env;
  if (!env) {
    return json({ ok: false, code: "PLATFORM_NOT_READY" }, { status: 503 });
  }
  const sessionId = ensureCartSession(cookies);
  const cartSvc = new CartService(env.DB);
  const cart = await cartSvc.ensureCart({
    sessionId,
    userId: locals.user?.id ?? null,
  });
  const body = (await request.json().catch(() => null)) as {
    code?: string;
  } | null;
  const one = typeof body?.code === "string" ? body.code.trim() : "";
  // Only real codes — preserve v3.4 attribution stashes so per-article
  // purchase attribution survives a customer changing their mind.
  if (cartCodes(cart.discountCode).length === 0) return json({ ok: true });
  const next = one ? withoutCartCode(cart.discountCode, one) : null;
  await drizzle(env.DB)
    .update(shopCarts)
    .set({ discountCode: next })
    .where(
      and(
        eq(shopCarts.id, cart.id),
        sql`${shopCarts.discountCode} NOT LIKE 'attribution:%'`,
      ),
    );
  return json({ ok: true, codes: cartCodes(next) });
};
