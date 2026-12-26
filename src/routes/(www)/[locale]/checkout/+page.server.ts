/**
 * /checkout — public checkout page.
 *
 * Shows a review of the cart with an email field. Submit triggers
 * POST /api/shop/checkout/start (reserves inventory + creates order),
 * then POST /api/shop/checkout/pay (creates Beam charge, returns URL).
 * Customer is redirected to Beam's payment page.
 *
 * If the cart is empty or expired, redirect back to /cart.
 */
import { error, redirect } from "@sveltejs/kit";
import { localePath, toLocale } from "$lib/i18n";
import { CartService } from "$plugins/shop/cart-service";
import { readCartSession } from "$plugins/shop/cart-cookie";
import { applyPendingDiscount } from "$lib/server/shop/discount-link";
import { quoteCart } from "$lib/server/shop/storefront-pricing";
import { discountThrottle } from "$lib/server/shop/rate-limit";
import { listAddresses } from "$lib/server/account";
import { promptpayDirectProblem } from "$plugins/shop/promptpay-direct";
import { readPromptpayDirectSettings } from "$plugins/shop/promptpay-direct.server";
import { readCodSettings } from "$plugins/shop/cod.server";
import { availableGatewayMethods } from "$plugins/shop/beam-config.server";
import type { PageServerLoad } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const load: PageServerLoad = async ({
  platform,
  cookies,
  locals,
  params,
  request,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  // Read-only: a page view never creates a cart row. No cart (or one
  // belonging to another account) means nothing to check out.
  const sessionId = readCartSession(cookies);
  const svc = new CartService(env.DB);
  const cart = sessionId
    ? await svc.findCart({ sessionId, userId: locals.user?.id ?? null })
    : null;
  let items = cart
    ? await svc.listCartItems(cart.id, toLocale(params.locale))
    : [];
  if (!cart || items.length === 0)
    throw redirect(303, localePath(toLocale(params.locale), "/cart"));
  const { needsShipping } = await svc.getCartShippingContext(cart.id);
  await applyPendingDiscount(
    env.DB,
    cookies,
    cart,
    locals.user,
    discountThrottle(env, request),
  );
  // The opening price (no address yet). The page asks
  // /api/shop/checkout/summary again as the shopper picks an address,
  // a shipping method and a payment method; checkout/start charges the
  // same quoteCart run.
  const quote = await quoteCart(env.DB, {
    cartId: cart.id,
    user: locals.user,
    reconcileGifts: cart.status === "open",
  });
  const ids = (xs: Array<{ id: string }>) =>
    xs
      .map((x) => x.id)
      .sort()
      .join(",");
  if (ids(quote.priced.lines) !== ids(items)) {
    items = await svc.listCartItems(cart.id, toLocale(params.locale));
  }
  const subtotal = items.reduce(
    (sum, i) => sum + i.priceSatangAtAdd * i.quantity,
    0,
  );
  const ppd = await readPromptpayDirectSettings(env.DB);
  const cod = await readCodSettings(env.DB);
  // v5.1 SF-01: offer only the gateway methods that can take a payment.
  const gateway = await availableGatewayMethods(env);
  return {
    gateway,
    summary: quote.summary,
    cart: {
      id: cart.id,
      status: cart.status,
      email: cart.email,
    },
    items,
    subtotalSatang: subtotal,
    // Display only; checkout/start re-prices and is the authority.
    totalSatang: quote.summary.totalSatang,
    // Physical goods: the address form starts open and cannot be
    // switched off (checkout/start refuses a shipping cart without one,
    // unless the deployment opted out).
    needsShipping,
    shippingAddressRequired:
      needsShipping && env.SHOP_SHIPPING_ADDRESS_OPTIONAL !== "true",
    userEmail: locals.user?.email ?? null,
    // PR 4: offered only when the owner switched it on with a valid
    // PromptPay ID and account name.
    promptpayDirect:
      promptpayDirectProblem(ppd) === null
        ? { accountName: ppd.accountName }
        : null,
    // PR 7: cash on delivery. A display hint only: checkout/start
    // re-checks the zone and the cap against its own totals.
    cod: cod.enabled
      ? {
          feeSatang: cod.feeSatang,
          maxOrderSatang: cod.maxOrderSatang,
          allowedZones: cod.allowedZones,
        }
      : null,
    // v3.17 D1: saved addresses prefill for signed-in customers.
    // Default-first ordering (listAddresses) — [0] is the prefill.
    savedAddresses: locals.user
      ? await listAddresses(env.DB, locals.user.id)
      : [],
  };
};
