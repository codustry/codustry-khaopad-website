/**
 * POST /api/shop/checkout/summary — the checkout page's price for the
 * address, shipping method and payment method currently chosen.
 *
 * Body: { address?: { countryCode, region?, postalCode?, phone? } | null,
 *         shippingMethod?: string | null, paymentMethod?: string,
 *         email?: string | null }
 * Returns: { ok: true, summary: CartSummary }
 *
 * The same `quoteCart` run checkout/start charges with, so the Pay button
 * shows the order's total: stacked discounts, BXGY, free gifts, the
 * shipping discount, the COD fee and tax. Read-only: it never writes
 * gift lines (the cart and checkout page loads do that).
 */
import { json } from "@sveltejs/kit";
import { CartService } from "$plugins/shop/cart-service";
import { readCartSession } from "$plugins/shop/cart-cookie";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import { quoteCart } from "$lib/server/shop/storefront-pricing";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

const str = (v: unknown, max: number): string | null =>
  typeof v === "string" && v.trim() ? v.trim().slice(0, max) : null;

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
  const sessionId = readCartSession(cookies);
  const cart = sessionId
    ? await new CartService(env.DB).findCart({
        sessionId,
        userId: locals.user?.id ?? null,
      })
    : null;
  if (!cart) return json({ ok: false, code: "NO_CART" }, { status: 404 });

  const body = ((await request.json().catch(() => null)) ?? {}) as Record<
    string,
    unknown
  >;
  const a =
    body.address && typeof body.address === "object"
      ? (body.address as Record<string, unknown>)
      : null;
  const country = str(a?.countryCode, 2)?.toUpperCase() ?? null;
  const quote = await quoteCart(env.DB, {
    cartId: cart.id,
    user: locals.user,
    email: str(body.email, 320),
    address:
      a && country && /^[A-Z]{2}$/.test(country)
        ? {
            countryCode: country,
            region: str(a.region, 100),
            postalCode: str(a.postalCode, 20),
            phone: str(a.phone, 40),
          }
        : null,
    shippingMethod: str(body.shippingMethod, 100),
    cod: body.paymentMethod === "cod",
    reconcileGifts: false,
  });
  return json(
    { ok: true, summary: quote.summary },
    { headers: { "cache-control": "private, no-store" } },
  );
};
