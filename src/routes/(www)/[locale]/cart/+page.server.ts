/**
 * /cart — public cart page (locale-agnostic).
 *
 * Lists the current cart's items, price snapshot vs current price,
 * quantity controls, remove buttons, subtotal. Empty state links
 * back to /en/products. Checkout button posts to /checkout.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { CartService } from "$plugins/shop/cart-service";
import { ensureCartSession, readCartSession } from "$plugins/shop/cart-cookie";
import { verifyRestoreToken } from "$plugins/shop/abandoned-cart-email";
import { applyPendingDiscount } from "$lib/server/shop/discount-link";
import { quoteCart } from "$lib/server/shop/storefront-pricing";
import { discountThrottle } from "$lib/server/shop/rate-limit";
import { toLocale } from "$lib/i18n";
import type { Actions, PageServerLoad } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const load: PageServerLoad = async ({
  platform,
  cookies,
  locals,
  depends,
  url,
  request,
  params,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  // Lets the page's qty/remove handlers refresh via
  // invalidate('/api/shop/cart') instead of a full location.reload().
  depends("/api/shop/cart");
  const svc = new CartService(env.DB);

  // Recovery-email link: ?restore=<signed token>. The GET only OFFERS the
  // restore — it verifies the token and checks the source cart is still
  // restorable, but claims nothing, mints no cookie and writes no row.
  // Mail security scanners and link previewers fetch every link in a
  // message before the customer sees it; when this GET consumed the
  // single-use token, the scanner used it up and the customer's click
  // found an expired link. The restore happens in the `restore` action
  // below, on the customer's button press (a POST, which scanners do not
  // send).
  const restoreToken = url.searchParams.get("restore");
  let restoreOffer: { token: string } | { invalid: true } | null = null;
  if (restoreToken !== null) {
    const sourceCartId = await verifyRestoreToken(
      env.BETTER_AUTH_SECRET,
      restoreToken,
    );
    restoreOffer =
      sourceCartId && (await svc.isRecoveredCartRestorable(sourceCartId))
        ? { token: restoreToken }
        : { invalid: true };
  }

  // Read-only (no cookie minted, no row inserted): the cart row is
  // created by the first add-to-cart, not by looking at an empty cart.
  const sessionId = readCartSession(cookies);
  const cart = sessionId
    ? await svc.findCart({ sessionId, userId: locals.user?.id ?? null })
    : null;
  let items = cart
    ? await svc.listCartItems(cart.id, toLocale(params.locale))
    : [];
  // A code from a shared link waits in a cookie until there is a cart.
  if (cart && items.length > 0) {
    await applyPendingDiscount(
      env.DB,
      cookies,
      cart,
      locals.user,
      discountThrottle(env, request),
    );
  }
  // The promotions engine prices the cart (and adds or removes free-gift
  // lines on an open cart) with the same run checkout/start charges.
  const quote =
    cart && items.length > 0
      ? await quoteCart(env.DB, {
          cartId: cart.id,
          user: locals.user,
          reconcileGifts: cart.status === "open",
        })
      : null;
  // Gift lines added or removed: list the cart again.
  const ids = (xs: Array<{ id: string }>) =>
    xs
      .map((x) => x.id)
      .sort()
      .join(",");
  if (cart && quote && ids(quote.priced.lines) !== ids(items)) {
    items = await svc.listCartItems(cart.id, toLocale(params.locale));
  }
  const subtotal = items.reduce(
    (sum, i) => sum + i.priceSatangAtAdd * i.quantity,
    0,
  );
  const priceChanges = items.filter(
    (i) => !i.isGift && i.priceSatangAtAdd !== i.currentPriceSatang,
  );
  return {
    summary: quote?.summary ?? null,
    cart: cart ? { id: cart.id, status: cart.status } : null,
    items,
    subtotalSatang: subtotal,
    itemCount: items.reduce((sum, i) => sum + (i.isGift ? 0 : i.quantity), 0),
    priceChanges,
    restoreOffer,
  };
};

export const actions: Actions = {
  /**
   * The customer pressed "Restore my items" on a recovery link. A valid,
   * unused token copies the lapsed checkout's items into THIS visitor's
   * cart (it never hands over the old cart or its session); the claim in
   * `restoreRecoveredCart` is atomic, so the token stays single-use, and
   * `verifyRestoreToken` enforces its expiry. This is the only path on
   * this page that mints the cart cookie and row: the visitor needs a
   * cart of their own to receive the items.
   */
  restore: async ({ request, platform, cookies, locals, url }) => {
    await requireShopEnabled(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const token = String(form.get("token") ?? "");
    const sourceCartId = await verifyRestoreToken(
      env.BETTER_AUTH_SECRET,
      token,
    );
    if (!sourceCartId) return fail(410, { restoreInvalid: true as const });
    const svc = new CartService(env.DB);
    if (!(await svc.isRecoveredCartRestorable(sourceCartId))) {
      // Checked before minting a cart so a used link creates nothing.
      return fail(410, { restoreInvalid: true as const });
    }
    const target = await svc.ensureCart({
      sessionId: ensureCartSession(cookies),
      userId: locals.user?.id,
    });
    const restored = await svc.restoreRecoveredCart(sourceCartId, target.id);
    if (restored === null) return fail(410, { restoreInvalid: true as const });
    // Back to the plain cart URL: a reload or a shared URL carries no token.
    throw redirect(303, url.pathname);
  },
};
