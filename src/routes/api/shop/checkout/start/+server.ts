import { dbErrorMessage } from "$lib/db-error";
/**
 * POST /api/shop/checkout/start — start checkout.
 *
 * Flips the cart to `checkout_started`, reserves inventory for
 * 15 minutes. Creates the order (status='pending', no charge yet).
 * The next call — /api/shop/checkout/pay — creates the Beam charge
 * and returns the payment URL/QR to the customer.
 *
 * Body: {
 *   email: string,
 *   shippingAddress?: OrderAddress,
 *   billingAddress?: OrderAddress,
 *   // #158: id of a shipping method quoted by the server (see
 *   // GET /api/shop/shipping/quotes). The client NEVER supplies a
 *   // price — only the method id; the amount is re-derived server-
 *   // side from the configured zones. Required when zones are
 *   // configured and a shipping address is supplied; omitted for
 *   // digital-goods carts and unconfigured stores.
 *   shippingMethod?: string,
 *   // PR 7: "cod" = cash on delivery. Decided here because the COD fee
 *   // is part of the total. The order is then complete: no /pay call
 *   // (the response says `cod: true`).
 *   paymentMethod?: "cod",
 * }
 * Returns: { orderId, orderNumber, reservations, expiresAt, cod? }
 *
 * Refusals the storefront handles specially:
 *   - 409 PRICE_CHANGED — a line's price moved since it was added; the
 *     cart now carries the current prices. Reload and confirm.
 *   - 409 CART_LOCKED — another checkout for this cart is in flight.
 *   - 409 DISCOUNT_UNAVAILABLE — the code's last use went to another
 *     checkout; resubmitting proceeds without it.
 *   - 409 DISCOUNT_INVALID — the cart's code no longer validates for this
 *     order (`reason`: NOT_YOUR_CODE, EXPIRED, MAX_REDEMPTIONS_HIT, ...).
 *     Nothing was claimed; fix the email/phone or remove the code.
 *   - 400 SHIPPING_ADDRESS_REQUIRED — the cart holds goods that ship.
 *   - 400 COD_UNAVAILABLE — cash on delivery is off, or not for this
 *     order (`reason`: disabled | no_shipping | zone | over_max).
 */
import { background } from "$lib/server/background";
import { error, json } from "@sveltejs/kit";
import {
  CartService,
  CartError,
  RESERVATION_TTL_MS,
} from "$plugins/shop/cart-service";
import {
  DiscountUnavailableError,
  OrderService,
  pendingOrderExpiryMs,
} from "$plugins/shop/order-service";
import { ensureCartSession } from "$plugins/shop/cart-cookie";
import { ShopValidationError } from "$plugins/shop/service";
import { quoteShipping } from "$plugins/shop/shipping";
import { CentralReserveError } from "$plugins/shop/order-service";
import { tonbabCentralReserver } from "$lib/server/connectors/tonbab-central";
import { orderDiscountsFrom, withoutCartCode } from "$plugins/shop/pricing";
import { blockingCode, quoteCart } from "$lib/server/shop/storefront-pricing";
import { validateOrderAddress } from "$lib/shop/address-validation";
import type { OrderAddress } from "$plugins/shop/order-service";
import { track, buildEventContext } from "$lib/server/analytics/track";
import { dispatchEvent } from "$lib/server/webhooks";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import { grantOrderAccess } from "$lib/server/shop/order-access";
import { syncCartAttribution } from "$lib/server/shop/cart-attribution";
import {
  RATE_LIMITED_BODY,
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  shopRateLimitsEnabled,
  rateLimitStore,
} from "$lib/server/shop/rate-limit";
import {
  COD_HOLD_MS,
  COD_METHOD,
  COD_PROVIDER,
  codProblem,
  codRef,
} from "$plugins/shop/cod";
import { readCodSettings } from "$plugins/shop/cod.server";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import { consentSettings } from "$lib/server/consent";
import { hashIp } from "$lib/server/forms";
import {
  buildOrderConsent,
  recordCheckoutConsent,
} from "$lib/server/consent/order";
import {
  captureConversionContext,
  enqueuePurchaseConversion,
} from "$lib/server/marketing/conversions";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

/** The checkout page (same-origin Referer, no query) for conversion APIs. */
function checkoutPageUrl(request: Request, url: URL): string {
  try {
    const ref = new URL(request.headers.get("referer") ?? "");
    if (ref.origin === url.origin) return `${ref.origin}${ref.pathname}`;
  } catch {
    /* no or bad referer */
  }
  return `${url.origin}/`;
}

/** KV key recording when the reservation sweep last ran. */
const LAST_SWEEP_KEY = "shop:lastSweepAt";

/**
 * #154 option (b): opportunistic sweep. Default installs ship with the
 * cron trigger commented out, so without this the expired-reservation
 * self-heal never runs at all. Piggyback on checkout-start (the moment
 * a stale `checkout_started` cart actually matters) and run the sweep
 * when the last run is older than the reservation TTL. Throttled via
 * KV so a burst of checkouts doesn't sweep on every request. Failures
 * must never fail checkout — log and move on.
 */
async function opportunisticSweep(
  env: App.Platform["env"],
  cartSvc: CartService,
) {
  try {
    const last = await env.CONTENT_CACHE.get(LAST_SWEEP_KEY);
    const lastMs = last ? Date.parse(last) : Number.NaN;
    if (Number.isFinite(lastMs) && Date.now() - lastMs < RESERVATION_TTL_MS) {
      return;
    }
    // Mark BEFORE sweeping — concurrent checkouts should not all run
    // the sweep; losing one tick to a failed sweep is the cheap error.
    await env.CONTENT_CACHE.put(LAST_SWEEP_KEY, new Date().toISOString());
    await cartSvc.sweepExpiredReservations();
    await cartSvc.sweepAbandonedCarts();
    // Unpaid orders past the expiry window are cancelled (releasing any
    // reserved discount use). Same throttle, same never-fail contract.
    await new OrderService(env.DB).expireStalePendingOrders(new Date(), {
      windowMs: pendingOrderExpiryMs(env.SHOP_PENDING_ORDER_EXPIRY_HOURS),
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[shop.checkout] opportunistic sweep failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }
}

export const POST: RequestHandler = async ({
  request,
  platform,
  cookies,
  locals,
  url,
}) => {
  await requireShopEnabled(locals);
  // Checkout creates orders and initiates charges — the highest-value
  // state change in the app, and it had no provenance check at all
  // while the lower-stakes cart routes did.
  const originGuard = requireSameOrigin(request, url);
  if (originGuard) return originGuard;
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  // Every start reserves stock for 15 minutes and writes an order. Cap it
  // per client so a script cannot keep real customers out of stock.
  if (
    shopRateLimitsEnabled(env) &&
    !(await hitRateLimit(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.checkoutStart,
      clientIp(request),
    ))
  ) {
    return json(RATE_LIMITED_BODY, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    email?: string;
    shippingAddress?: unknown;
    billingAddress?: unknown;
    shippingMethod?: unknown;
    paymentMethod?: unknown;
    /**
     * v3.4 federation: article slug the visitor came from before
     * they entered the funnel. Client reads this from
     * sessionStorage (stashed by the product page). Resolved to
     * an article id server-side and included in the analytics
     * purchase event so per-article dashboards can show
     * "products this article drove" with accurate revenue.
     */
    attributedArticleSlug?: string;
    /**
     * PDPA: the checkout's marketing opt-in checkbox (unticked by
     * default). Only `true` counts as consent.
     */
    marketingOptIn?: unknown;
  } | null;
  // Stored lowercased: every access path compares case-insensitively,
  // and the order lookup form must match whatever casing was typed.
  const email = String(body?.email ?? "")
    .trim()
    .toLowerCase();
  if (!email || !email.includes("@")) {
    return json(
      { ok: false, code: "INVALID_EMAIL", message: "Valid email required" },
      { status: 400 },
    );
  }

  try {
    const sessionId = ensureCartSession(cookies);
    const cartSvc = new CartService(env.DB);
    await opportunisticSweep(env, cartSvc);
    const cart = await cartSvc.ensureCart({
      sessionId,
      userId: locals.user?.id ?? null,
    });

    // #217: an empty cart is refused before anything is priced. A retry
    // after the first start (which emptied the cart into an order) used
    // to fail as INVALID_SHIPPING_METHOD — or, with a flat rate, quote
    // shipping on nothing.
    if ((await cartSvc.listCartItems(cart.id)).length === 0) {
      return json(
        { ok: false, code: "CART_EMPTY", message: "Cart is empty" },
        { status: 400 },
      );
    }

    // Every line must still be for sale, at the price the customer is
    // about to pay. Stale snapshots are refreshed and the request is
    // refused with PRICE_CHANGED so the storefront can show the new
    // total before the customer commits (CartError → 400 below).
    await cartSvc.assertReadyForCheckout(cart.id);

    // #155: validate address blobs BEFORE any state changes. Absent
    // addresses stay allowed (digital goods); present-but-invalid is
    // a 400 naming the first failing field. Seam note: when a shop
    // plugin config surface exists, read an AddressValidator override
    // from it here instead of hardcoding the default.
    let shippingAddress: OrderAddress | null = null;
    let billingAddress: OrderAddress | null = null;
    if (body?.shippingAddress != null) {
      const result = validateOrderAddress(body.shippingAddress);
      if (!result.ok) {
        return json(
          {
            ok: false,
            code: "INVALID_ADDRESS",
            message: `shippingAddress: ${result.message}`,
          },
          { status: 400 },
        );
      }
      shippingAddress = result.address;
    }
    if (body?.billingAddress != null) {
      const result = validateOrderAddress(body.billingAddress);
      if (!result.ok) {
        return json(
          {
            ok: false,
            code: "INVALID_ADDRESS",
            message: `billingAddress: ${result.message}`,
          },
          { status: 400 },
        );
      }
      billingAddress = result.address;
    }

    // #158: price shipping server-side. The client sends only a method
    // id; the amount comes from quoteShipping() against the cart's own
    // subtotal/weight — never from the request. No address → quote
    // against the fallback ("*") zone, matching the engine's zone
    // semantics.
    const shippingContext = await cartSvc.getCartShippingContext(cart.id);
    // Physical goods need somewhere to go — and a shipping charge. A cart
    // with any requiresShipping line is refused without an address
    // (otherwise "no address" meant "no shipping fee"). Deployments whose
    // physical goods never ship (pickup-only) opt out with
    // SHOP_SHIPPING_ADDRESS_OPTIONAL=true.
    if (
      shippingContext.needsShipping &&
      !shippingAddress &&
      env.SHOP_SHIPPING_ADDRESS_OPTIONAL !== "true"
    ) {
      return json(
        {
          ok: false,
          code: "SHIPPING_ADDRESS_REQUIRED",
          message: "Enter a shipping address to continue",
        },
        { status: 400 },
      );
    }
    const requestedMethod =
      typeof body?.shippingMethod === "string" && body.shippingMethod !== ""
        ? body.shippingMethod
        : null;
    const quotes = await quoteShipping(env.DB, {
      countryCode: shippingAddress?.countryCode ?? "",
      totalWeightGrams: shippingContext.totalWeightGrams,
      subtotalSatang: shippingContext.subtotalSatang,
    });
    let shippingSatang = 0;
    let shippingZoneId: string | null = null;
    if (requestedMethod) {
      const chosen = quotes.find((q) => q.methodId === requestedMethod);
      if (!chosen) {
        // Validation failure, NOT a fallback to zero — silently
        // shipping for free on a bogus id would be a money bug.
        return json(
          {
            ok: false,
            code: "INVALID_SHIPPING_METHOD",
            message: "The selected shipping method is not available",
          },
          { status: 400 },
        );
      }
      shippingSatang = chosen.amountSatang;
      shippingZoneId = chosen.zoneId;
    } else if (quotes.length > 0 && shippingAddress) {
      // Zones are configured and the customer gave a shipping address
      // — a method choice is mandatory. When quotes are empty the
      // store simply hasn't configured shipping; it still sells at 0.
      // No address + no method is the digital-goods path, also 0.
      return json(
        {
          ok: false,
          code: "SHIPPING_METHOD_REQUIRED",
          message: "Select a shipping method to continue",
        },
        { status: 400 },
      );
    }

    // Promotions engine: one quoteCart run prices the cart exactly as the
    // checkout page's Pay button showed it — every code on the cart and
    // every automatic discount that combines (product → order →
    // shipping), BXGY, free gifts (the gift line is added here, before
    // the cart is locked, so it is reserved with the rest), the
    // shipping discount, the COD fee (after discounts: a free-shipping
    // discount never covers the COD fee) and tax against the shipping
    // destination (#107/#112). The quoted shipping matches the
    // validation above; the amount never comes from the request.
    const wantsCod = body?.paymentMethod === COD_METHOD;
    const codSettings = wantsCod ? await readCodSettings(env.DB) : null;
    const quoteInput = {
      cartId: cart.id,
      user: locals.user,
      email,
      address: shippingAddress
        ? {
            countryCode: shippingAddress.countryCode,
            region: shippingAddress.region ?? null,
            postalCode: shippingAddress.postalCode ?? null,
            // 0052: phone-bound codes and phone-keyed per-customer caps.
            phone: shippingAddress.phone ?? null,
          }
        : null,
      shippingMethod: requestedMethod,
      cod: wantsCod,
    };
    const quote = await quoteCart(env.DB, {
      ...quoteInput,
      reconcileGifts: true,
    });
    // Refuse rather than drop a code the page showed: an order placed
    // without it would charge more than the button said. Common for a
    // personal code checked before the email or phone was known
    // (NOT_YOUR_CODE), and for a code that expired or ran out since the
    // cart. A code that merely lost to a better discount is fine: the
    // total already left it out. Nothing is claimed yet.
    const blocked = blockingCode(quote.summary);
    if (blocked) {
      return json(
        {
          ok: false,
          code: "DISCOUNT_INVALID",
          reason: blocked.reason,
          discountCode: blocked.code,
          message: `Discount code ${blocked.code}: ${blocked.reason}`,
        },
        { status: 409 },
      );
    }
    if (quote.shipping.satang !== shippingSatang) {
      // Both come from quoteShipping for the same method: a mismatch is
      // a bug, and charging either number would be wrong.
      throw new Error(
        `shipping quote mismatch: ${quote.shipping.satang} != ${shippingSatang}`,
      );
    }
    const codFeeSatang = quote.codFeeSatang;
    const taxRate = quote.tax;
    const totals = quote.priced.totals;

    if (codSettings) {
      const problem = codProblem(codSettings, {
        totalSatang: totals.totalSatang,
        zoneId: shippingZoneId,
        shipsGoods: shippingContext.needsShipping && shippingAddress !== null,
      });
      if (problem) {
        // Refused before the cart is claimed: nothing to undo.
        return json(
          {
            ok: false,
            code: "COD_UNAVAILABLE",
            reason: problem,
            message: "Cash on delivery is not available for this order",
          },
          { status: 400 },
        );
      }
    }
    // v3.4: resolve attributedArticleSlug → article id (used by the
    // analytics purchase event and, with consent, the order attribution).
    let attributedArticleId: string | undefined;
    if (
      body?.attributedArticleSlug &&
      // Cap length at 128 chars — slugify's practical max is ~80,
      // this leaves headroom without inviting a DOS via a 100KB
      // payload dropped into getArticleBySlug.
      body.attributedArticleSlug.length <= 128 &&
      /^[a-z0-9-]+$/.test(body.attributedArticleSlug)
    ) {
      try {
        const article = await locals.content.getArticleBySlug(
          body.attributedArticleSlug,
        );
        if (article) attributedArticleId = article.id;
      } catch {
        /* content provider unavailable — attribution stays undefined */
      }
    }
    // 0053: refresh the cart's attribution from the consent-gated
    // cookie; createFromCart snapshots it onto the order.
    await syncCartAttribution(env.DB, cart, cookies, {
      referringArticleId: attributedArticleId ?? null,
    });

    // Claims the cart atomically (a concurrent start on the same cart
    // gets CART_LOCKED) and reserves every line.
    const { reservations } = await cartSvc.startCheckout({
      cartId: cart.id,
      email,
    });

    // The cart is locked now: price it once more, read-only. A total that
    // moved between the first quote and the lock (a code used up, a gift
    // that ran out, a concurrent edit) is refused, never charged
    // silently.
    const locked = await quoteCart(env.DB, {
      ...quoteInput,
      reconcileGifts: false,
    });
    if (
      locked.priced.totals.totalSatang !== totals.totalSatang ||
      locked.priced.totals.discountSatang !== totals.discountSatang
    ) {
      await cartSvc.abortCheckout(cart.id).catch(() => {});
      return json(
        {
          ok: false,
          code: "PRICE_CHANGED",
          message: "Your total changed — review it and try again",
        },
        { status: 409 },
      );
    }
    const orderDiscounts = orderDiscountsFrom(locked.priced);

    // #113: createFromCart emits order.created through the core
    // webhook dispatcher (fire-and-forget, no PII in the payload).
    const orderSvc = new OrderService(env.DB, {
      emitEvent: (event, payload) =>
        background(platform, dispatchEvent(locals.content, { event, payload })),
    });
    // B6 (#108): createFromCart allocates the goods discount across
    // order lines internally via the same pure allocateDiscount() the
    // totals engine uses (Σ line allocations === goods discount
    // exactly), persisting shop_order_items.discount_allocated_satang.
    //
    // 0038: it also reserves the discount use atomically against the
    // code's caps (DiscountUnavailableError when a concurrent checkout
    // took the last one), records the cart and discount on the order,
    // and takes the customer from THIS request — not from the cart,
    // which may be bound to whoever used the browser before.
    let created: { orderId: string; orderNumber: string };
    try {
      created = await orderSvc.createFromCart({
        cartId: cart.id,
        email,
        userId: locals.user?.id ?? null,
        providerName: wantsCod ? COD_PROVIDER : "beam",
        shippingAddress,
        billingAddress,
        shippingSatang: shippingSatang + codFeeSatang,
        codFeeSatang,
        taxSatang: totals.taxSatang,
        // D5 (0028): persist the inclusive-mode VAT breakout + the tax
        // mode snapshot so the finance report can label VAT per order.
        taxIncludedSatang: totals.taxIncludedSatang,
        taxMode: taxRate.pricesIncludeTax ? "inclusive" : "exclusive",
        discountSatang: totals.discountSatang,
        // Every discount the engine applied, with its per-line allocations
        // and shipping part; createFromCart reserves each one atomically.
        discounts: orderDiscounts,
        userPhone: shippingAddress?.phone ?? null,
        // Promotions §7: cross-channel codes are reserved at Tonbab too.
        centralReserve: tonbabCentralReserver({
          env,
          content: locals.content,
        }),
      });
    } catch (err) {
      // No order was written: give the stock back and reopen the cart
      // so the customer can simply submit again. Not for CART_LOCKED —
      // that means this cart already HAS an order, which owns the cart.
      if (!(err instanceof CartError && err.reason === "CART_LOCKED")) {
        await cartSvc.abortCheckout(cart.id).catch((abortErr: unknown) => {
          console.warn(
            "[shop.checkout] abortCheckout failed:",
            abortErr instanceof Error ? abortErr.message : abortErr,
          );
        });
      }
      if (err instanceof CentralReserveError) {
        if (err.kind === "unreachable") {
          // Fail closed: the code may already be used on another channel.
          // It stays on the cart so the customer can retry or remove it.
          console.warn(
            `[shop.checkout] central reserve unreachable for ${err.code}: ${err.detail}`,
          );
          return json(
            {
              ok: false,
              code: "DISCOUNT_UNVERIFIABLE",
              discountCode: err.code,
              message:
                "We can't verify this code right now. Try again in a moment, or remove it to continue.",
            },
            { status: 409 },
          );
        }
        // Every other refusal takes the code off the cart. Only an
        // explicit code_used also disables it here: a code held by an
        // order in flight (code_reserved, possibly this shopper's own
        // timed-out attempt) or refused for another reason may still be
        // good.
        const next = withoutCartCode(cart.discountCode, err.code);
        await env.DB.prepare(
          `UPDATE shop_carts SET discount_code = ?2
           WHERE id = ?1 AND discount_code NOT LIKE 'attribution:%'`,
        )
          .bind(cart.id, next)
          .run()
          .catch(() => {});
        if (err.kind === "code_reserved") {
          return json(
            {
              ok: false,
              code: "DISCOUNT_HELD",
              discountCode: err.code,
              message:
                "This code is being used in another order right now. Try again shortly, or continue without it.",
            },
            { status: 409 },
          );
        }
        if (err.kind === "code_used") {
          await env.DB.prepare(
            `UPDATE shop_discount_redeem_codes
             SET status = 'disabled', disabled_reason = 'used_elsewhere', updated_at = ?2
             WHERE code = ?1 AND status = 'active'`,
          )
            .bind(err.code, new Date().toISOString())
            .run()
            .catch(() => {});
          return json(
            {
              ok: false,
              code: "DISCOUNT_INVALID",
              reason: "MAX_REDEMPTIONS_HIT",
              discountCode: err.code,
              message: `Discount code ${err.code} has already been used`,
            },
            { status: 409 },
          );
        }
        console.warn(
          `[shop.checkout] central reserve refused ${err.code}: ${err.detail}`,
        );
        return json(
          {
            ok: false,
            code: "DISCOUNT_INVALID",
            reason: "NOT_ELIGIBLE",
            discountCode: err.code,
            message: `Discount code ${err.code} can't be used for this order`,
          },
          { status: 409 },
        );
      }
      if (err instanceof DiscountUnavailableError) {
        // The cart's code lost the race for its last use. Take it off the
        // cart so the resubmit the message asks for goes through without
        // it (it would otherwise be refused as DISCOUNT_INVALID). Only
        // when the code was the discount chosen: a code that lost to an
        // automatic discount is still good.
        // The code that lost the race for its last use comes off the cart,
        // so the resubmit the message asks for goes through without it.
        const typed = orderDiscounts.filter((d) => d.method === "code");
        const match = typed.filter((d) => d.discountId === err.discountId);
        const lost = match.length ? match : typed;
        if (lost.length) {
          const next = lost.reduce<string | null>(
            (stored, d) => withoutCartCode(stored, d.code),
            cart.discountCode,
          );
          await env.DB.prepare(
            `UPDATE shop_carts SET discount_code = ?2
             WHERE id = ?1 AND discount_code NOT LIKE 'attribution:%'`,
          )
            .bind(cart.id, next)
            .run()
            .catch(() => {
              /* best-effort: the resubmit then explains the code instead */
            });
        }
        return json(
          {
            ok: false,
            code: "DISCOUNT_UNAVAILABLE",
            message:
              "Your discount code was just used up — place the order again to continue without it",
          },
          { status: 409 },
        );
      }
      throw err;
    }
    const { orderId, orderNumber } = created;
    // 0035: tie the holds just taken to this order (see markPaid).
    await cartSvc.linkHoldsToOrder(
      reservations.map((r) => r.cartItemId),
      orderId,
    );
    if (wantsCod) {
      // The order is placed: open its COD attempt in the payment ledger
      // and hold the stock until the cash is collected (or the order is
      // cancelled). Best-effort like /pay's hold extension: the order
      // exists either way, and /pay repeats both for a COD order.
      try {
        await orderSvc.attachProviderCharge({
          orderId,
          providerChargeId: codRef(orderNumber),
          providerName: COD_PROVIDER,
          method: COD_METHOD,
        });
        await cartSvc.extendOrderHolds(
          orderId,
          new Date(Date.now() + COD_HOLD_MS),
        );
      } catch (err) {
        console.warn(
          `[shop.checkout] COD setup for ${orderNumber} incomplete:`,
          err instanceof Error ? dbErrorMessage(err) : err,
        );
      }
    }

    // Track begin_checkout. Uses reservations for item count/subtotal
    // since we don't want to re-hydrate the cart just for analytics.
    // v3.4: resolve attributedArticleSlug → article id and include in
    // the event properties. The webhook's `purchase` event copies it
    // forward — dashboard's article analytics reads attributedArticleId
    // from `purchase` events to power the "products this article drove"
    // panel.
    background(
      platform,
      track(
        env.DB,
        "begin_checkout",
        {
          cartId: cart.id,
          itemCount: reservations.reduce((s, r) => s + r.quantity, 0),
          subtotalSatang: 0, // exact subtotal is on the order; dashboard joins if needed
        },
        buildEventContext({
          url,
          request,
          sessionId,
          userId: locals.user?.id ?? null,
        }),
      ),
    );
    if (attributedArticleId) {
      // Persist attribution in the cart's discountCode column
      // (unused for v3.4; discount codes ship in v3.5 with a
      // dedicated table). Overloads the column temporarily so the
      // webhook can read `attribution:<articleId>` back at markPaid.
      //
      // Guarded: only writes when the column is NULL or already
      // carries an attribution — never overwrites a real coupon
      // code. When v3.5 discount codes land, they'll write with a
      // different prefix (or migrate off this column entirely) so
      // this coexists cleanly.
      const { drizzle } = await import("drizzle-orm/d1");
      const { eq, and, or, sql, isNull } = await import("drizzle-orm");
      const { shopCarts } = await import("$plugins/shop/schema-cart");
      try {
        await drizzle(env.DB)
          .update(shopCarts)
          .set({ discountCode: `attribution:${attributedArticleId}` })
          .where(
            and(
              eq(shopCarts.id, cart.id),
              or(
                isNull(shopCarts.discountCode),
                sql`${shopCarts.discountCode} LIKE 'attribution:%'`,
              ),
            ),
          );
      } catch {
        /* best-effort — attribution loss is acceptable */
      }
    }

    // PDPA consent v2: freeze the buyer's cookie-banner purposes and the
    // marketing opt-in onto the order; a ticked box also records email
    // marketing consent on the customer. Never fails the checkout.
    const consentSnapshot = buildOrderConsent(
      parseConsent(cookies.get(CONSENT_COOKIE)),
      body?.marketingOptIn === true,
      consentSettings(await locals.content.getSettings().catch(() => null))
        .policyVersion,
    );
    await recordCheckoutConsent(env.DB, {
      orderId,
      email,
      userId: locals.user?.id ?? null,
      snapshot: consentSnapshot,
      ipHash: await hashIp(clientIp(request), env.BETTER_AUTH_SECRET),
    });
    // Server-side conversions: queued only with analytics or marketing
    // consent, sent after payment (flushConversions). Best-effort.
    await enqueuePurchaseConversion(env.DB, {
      orderId,
      orderNumber,
      context: captureConversionContext(
        consentSnapshot,
        cookies,
        request,
        checkoutPageUrl(request, url),
      ),
    }).catch((err: unknown) => {
      console.warn(
        "[shop.checkout] conversion not queued:",
        err instanceof Error ? err.message : err,
      );
    });

    // Lets this browser open its own order page after paying — the
    // payment provider returns the customer to /order/<number> with no
    // email in the URL (order-access.ts).
    await grantOrderAccess(cookies, env.BETTER_AUTH_SECRET, orderNumber);

    return json({
      ok: true,
      orderId,
      orderNumber,
      reservations,
      ...(wantsCod ? { cod: true } : {}),
    });
  } catch (err) {
    if (err instanceof CartError) {
      return json(
        {
          ok: false,
          code: err.reason,
          message: err.message,
          cartItemId: err.cartItemId,
        },
        // PRICE_CHANGED / CART_LOCKED are conflicts the customer resolves
        // by reviewing and resubmitting; everything else is a 400.
        {
          status:
            err.reason === "PRICE_CHANGED" || err.reason === "CART_LOCKED"
              ? 409
              : 400,
        },
      );
    }
    if (err instanceof ShopValidationError) {
      return json(
        { ok: false, code: err.code, message: err.message, field: err.field },
        { status: 400 },
      );
    }
    // #154: never surface SvelteKit's bare {"message":"Internal Error"}
    // for checkout — log the real cause (visible in `wrangler tail`)
    // and return a structured, non-leaking failure the storefront can
    // render.
    // eslint-disable-next-line no-console
    console.error(
      "[shop.checkout] start failed unexpectedly:",
      err instanceof Error ? (err.stack ?? err.message) : err,
    );
    return json(
      {
        ok: false,
        code: "UNEXPECTED_ERROR",
        message:
          "Checkout failed unexpectedly — try again; if it persists, contact the store.",
      },
      { status: 500 },
    );
  }
};
