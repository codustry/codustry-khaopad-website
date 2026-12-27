/**
 * /order/[orderNumber] — customer order status page.
 *
 * Access rules live in $lib/server/shop/order-access (v4.5.1): staff,
 * the owning customer, the order's email (?email=, or /lookup), or the
 * browser that placed the order. Shopify's "order lookup" pattern — no
 * account required to check on your purchase.
 *
 * Displays: order summary, line items with snapshot titles, current
 * status (pending → paid → fulfilled → delivered → refunded),
 * shipping address if present.
 *
 * v3.16 (C1/C10, additive):
 *   - Shipped orders show carrier + tracking link (carriers.ts).
 *   - "Request return" form, shown only when financial =
 *     paid|partially_refunded AND fulfillment = fulfilled|delivered.
 *     Auth = possession of the order-number + email URL — exactly the
 *     /lookup model; the action re-verifies the email against the
 *     order rather than trusting the page.
 */
import { background } from "$lib/server/background";
import { flushConversions } from "$lib/server/marketing/conversions";
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray } from "drizzle-orm";
import {
  shopProductLocalizations,
  shopProducts,
  shopProductVariants,
} from "$plugins/shop/schema";
import { OrderService, orderLineTitle } from "$plugins/shop/order-service";
import { toLocale } from "$lib/i18n";
import { ShopValidationError } from "$plugins/shop/service";
import { clearCartSession } from "$plugins/shop/cart-cookie";
import { carrierLabel, trackingUrl } from "$plugins/shop/carriers";
import { canViewOrder, payLinkAccess } from "$lib/server/shop/order-access";
import { orderEmailThrottle } from "$lib/server/shop/rate-limit";
import {
  PROMPTPAY_DIRECT,
  promptpayDirectProblem,
  promptpayDirectQr,
} from "$plugins/shop/promptpay-direct";
import { readPromptpayDirectSettings } from "$plugins/shop/promptpay-direct.server";
import {
  customerSlipView,
  handleCustomerSlipUpload,
  precheckSlipUpload,
} from "$plugins/shop/slip-upload.server";
import type { BackgroundPlatform } from "$lib/server/background";
import { COD_PROVIDER } from "$plugins/shop/cod";
import type { Actions, PageServerLoad } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const load: PageServerLoad = async ({
  params,
  platform,
  url,
  cookies,
  locals,
  request,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  const orderSvc = new OrderService(env.DB);
  const order = await orderSvc.getOrderByNumber(params.orderNumber);
  // PR 8: a pay link staff sent (`?access=`, the access cookie's own
  // HMAC). Valid only while the order awaits payment: this browser is
  // then remembered and the token leaves the URL (history, referrers).
  if (order) {
    const clean = await payLinkAccess({
      order,
      url,
      cookies,
      secret: env.BETTER_AUTH_SECRET,
    });
    if (clean) throw redirect(303, clean);
  }
  // v4.5.1: the number alone used to be enough — and numbers are
  // sequential. A refusal is the same 404 as a missing order.
  if (
    !order ||
    !(await canViewOrder({
      order,
      user: locals.user,
      email: url.searchParams.get("email"),
      cookies,
      secret: env.BETTER_AUTH_SECRET,
      throttle: orderEmailThrottle(env, request),
    }))
  ) {
    throw error(404, "Order not found");
  }
  // The buyer usually lands here right after paying: send any queued,
  // consent-gated server-side conversion in the background.
  if (order.paidAt) {
    background(platform, flushConversions(env, { orderId: order.id }));
  }

  // If the customer just paid, clear the cart cookie so their next
  // visit starts fresh. Idempotent — subsequent visits are no-ops.
  if (order.status === "paid") {
    clearCartSession(cookies);
  }

  // Parse shipping address JSON for the template.
  const direct =
    order.status === "pending" && order.providerName === PROMPTPAY_DIRECT;
  const directSettings = direct
    ? await readPromptpayDirectSettings(env.DB)
    : null;
  const directQr =
    directSettings && !promptpayDirectProblem(directSettings)
      ? promptpayDirectQr(directSettings, order.totalSatang)
      : null;
  // PR 6: the customer's transfer slip (upload + status), direct
  // PromptPay orders only. The provider's findings never reach the page.
  const slip =
    order.providerName === PROMPTPAY_DIRECT
      ? await customerSlipView(env, order)
      : null;

  const shippingAddress = order.shippingAddressJson
    ? (JSON.parse(order.shippingAddressJson) as {
        name: string;
        line1: string;
        line2?: string;
        city: string;
        region?: string;
        postalCode: string;
        countryCode: string;
      })
    : null;

  // C1: latest shipment for the tracking block. Only resolved when the
  // order actually shipped — pending/paid orders skip the query.
  const shipped =
    order.fulfillmentStatus === "fulfilled" ||
    order.fulfillmentStatus === "delivered";
  const fulfillment = shipped
    ? await orderSvc.latestFulfillment(order.id)
    : null;

  // C10: return eligibility + any existing return's state.
  const returns = await orderSvc.listReturns(order.id);
  const activeReturn = returns[0] ?? null;
  const canRequestReturn =
    (order.financialStatus === "paid" ||
      order.financialStatus === "partially_refunded") &&
    shipped &&
    !returns.some(
      (r) =>
        r.state === "requested" ||
        r.state === "approved" ||
        r.state === "received",
    );

  // HIGH 4: resolve each line's variant → product → slug so the order
  // page can link items back to the product. The visible text stays the
  // historical titleSnapshot; only the href comes from the live catalog.
  // A product that has since been deleted simply yields no link.
  const db = drizzle(env.DB);
  const orderVariantIds = Array.from(
    new Set(order.items.map((i) => i.variantId).filter(Boolean)),
  );
  const slugByVariantId = new Map<string, string>();
  // v5.1 SF-03: the snapshot is the English title. On another locale the
  // line reads in that language when the product still has a title in
  // it; the snapshot stays the record (receipts, admin) and the fallback.
  const pageLocale = toLocale(params.locale);
  const localTitleByVariantId = new Map<string, string>();
  if (orderVariantIds.length > 0) {
    try {
      const variantRows = await db
        .select({
          id: shopProductVariants.id,
          productId: shopProductVariants.productId,
          titleCached: shopProductVariants.titleCached,
        })
        .from(shopProductVariants)
        .where(inArray(shopProductVariants.id, orderVariantIds))
        .all();
      const productIds = Array.from(
        new Set(variantRows.map((v) => v.productId)),
      );
      if (productIds.length > 0) {
        const productRows = await db
          .select({
            id: shopProducts.id,
            slug: shopProducts.slug,
            status: shopProducts.status,
          })
          .from(shopProducts)
          .where(inArray(shopProducts.id, productIds))
          .all();
        // Only link products a customer can actually still open.
        const slugByProductId = new Map(
          productRows
            .filter((p) => p.status === "active")
            .map((p) => [p.id, p.slug]),
        );
        for (const v of variantRows) {
          const slug = slugByProductId.get(v.productId);
          if (slug) slugByVariantId.set(v.id, slug);
        }
        if (pageLocale !== "en") {
          const locs = await db
            .select({
              productId: shopProductLocalizations.productId,
              title: shopProductLocalizations.title,
            })
            .from(shopProductLocalizations)
            .where(
              and(
                inArray(shopProductLocalizations.productId, productIds),
                eq(shopProductLocalizations.locale, pageLocale),
              ),
            )
            .all();
          const titleByProduct = new Map(
            locs
              .filter((l) => l.title?.trim())
              .map((l) => [l.productId, l.title]),
          );
          for (const v of variantRows) {
            const name = titleByProduct.get(v.productId);
            if (name) {
              localTitleByVariantId.set(
                v.id,
                orderLineTitle(name, v.titleCached),
              );
            }
          }
        }
      }
    } catch (err) {
      // A failed slug lookup degrades to unlinked titles — it must never
      // break a customer's view of their own order.
      console.error("order item slug lookup failed", err);
    }
  }

  return {
    fulfillment: fulfillment
      ? {
          carrierLabel: fulfillment.carrier
            ? carrierLabel(fulfillment.carrier)
            : null,
          trackingNumber: fulfillment.trackingNumber,
          trackingUrl: trackingUrl(
            fulfillment.carrier,
            fulfillment.trackingNumber,
          ),
        }
      : null,
    canRequestReturn,
    activeReturn: activeReturn
      ? { state: activeReturn.state, createdAt: activeReturn.createdAt }
      : null,
    order: {
      orderNumber: order.orderNumber,
      status: order.status,
      email: order.email,
      subtotalSatang: order.subtotalSatang,
      shippingSatang: order.shippingSatang,
      codFeeSatang: order.codFeeSatang ?? 0,
      taxSatang: order.taxSatang,
      discountSatang: order.discountSatang,
      totalSatang: order.totalSatang,
      createdAt: order.createdAt,
      paidAt: order.paidAt,
      fulfilledAt: order.fulfilledAt,
      deliveredAt: order.deliveredAt,
      items: order.items.map((i) => ({
        id: i.id,
        titleSnapshot: i.titleSnapshot,
        displayTitle: localTitleByVariantId.get(i.variantId) ?? i.titleSnapshot,
        // With skuSnapshot, gives the pixel purchase item id (catalogItemId,
        // the same id the server conversion and the product feeds use).
        variantId: i.variantId,
        productSlug: slugByVariantId.get(i.variantId) ?? null,
        skuSnapshot: i.skuSnapshot,
        priceSnapshotSatang: i.priceSnapshotSatang,
        quantity: i.quantity,
        lineSubtotalSatang: i.lineSubtotalSatang,
      })),
    },
    shippingAddress,
    // PR 4: a direct-PromptPay order waits for staff to confirm the
    // transfer. Show the QR (current settings, exact amount) instead of
    // a gateway retry; null when the method has since been switched off.
    directTransfer: directQr
      ? {
          image: directQr.image,
          accountName: directQr.accountName,
          // SF-13: shown with a copy button so a shopper paying on the
          // same phone can type it into their bank app. The QR already
          // encodes it, so nothing new is disclosed.
          promptpayId: directSettings?.promptpayId ?? "",
          amountSatang: directQr.amountSatang,
        }
      : null,
    isDirectTransfer: direct,
    // PR 7: cash on delivery: nothing to pay online, no retry button.
    isCod: order.providerName === COD_PROVIDER,
    slip,
    // Echoed into the upload form: the action URL drops the page's query.
    accessEmail: url.searchParams.get("email"),
  };
};

export const actions: Actions = {
  /**
   * PR 6: the customer sends their transfer slip (multipart: `slip` image,
   * `qr` = the slip QR text decoded in the browser, `email` = the access
   * proof from the page URL). Same access rules as the page; a refusal
   * is the same 404. Limits, rate limits and the check itself are in
   * slip-upload.server.ts.
   */
  uploadSlip: async ({ request, params, platform, locals, cookies, url }) => {
    await requireShopEnabled(locals);
    const env = platform?.env;
    if (!env) return fail(503, { slipError: "error" as const });
    const pre = await precheckSlipUpload(env, request);
    if (pre) return fail(pre.status, { slipError: pre.code });
    const fd = await request.formData();
    const orderSvc = new OrderService(env.DB);
    const order = await orderSvc.getOrderByNumber(params.orderNumber);
    if (
      !order ||
      !(await canViewOrder({
        order,
        user: locals.user,
        email: String(fd.get("email") ?? "").trim() || null,
        cookies,
        secret: env.BETTER_AUTH_SECRET,
        throttle: orderEmailThrottle(env, request),
      }))
    ) {
      return fail(404, { slipError: "not_found" as const });
    }
    const res = await handleCustomerSlipUpload(
      {
        env,
        content: locals.content,
        url,
        request,
        platform: platform as BackgroundPlatform | undefined,
      },
      { order, form: fd },
    );
    if (!res.ok) return fail(res.status, { slipError: res.code });
    return { slipSent: res.state, slipPaid: res.paid };
  },

  /**
   * C10: customer return request. Auth model = /lookup: the requester
   * must present the order number (URL) AND the order's email (form
   * field, or their session). The service enforces the state guards
   * (must be paid + shipped, no return already in flight).
   */
  requestReturn: async ({ request, params, platform, locals, cookies }) => {
    await requireShopEnabled(locals);
    const env = platform?.env;
    if (!env) return fail(503, { error: "unavailable" });
    const fd = await request.formData();
    const email = String(fd.get("email") ?? "").trim();
    const reasonText = String(fd.get("reason") ?? "")
      .trim()
      .slice(0, 500);

    const orderSvc = new OrderService(env.DB);
    // Re-verify possession server-side — never trust the page state.
    const order = await orderSvc.getOrderByNumber(params.orderNumber);
    if (
      !order ||
      !(await canViewOrder({
        order,
        user: locals.user,
        email,
        cookies,
        secret: env.BETTER_AUTH_SECRET,
        throttle: orderEmailThrottle(env, request),
      }))
    ) {
      return fail(404, { error: "not_found" });
    }

    try {
      await orderSvc.requestReturn({
        orderId: order.id,
        reasonText: reasonText || null,
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        return fail(400, { error: "not_returnable" });
      }
      throw err;
    }
    return { returnRequested: true };
  },
};
