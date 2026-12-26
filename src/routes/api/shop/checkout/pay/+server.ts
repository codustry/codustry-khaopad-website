import { dbErrorMessage } from "$lib/db-error";
/**
 * POST /api/shop/checkout/pay — create a payment charge for a pending order.
 *
 * Body: { orderId?: string, orderNumber?: string, email?: string,
 *         method?: "promptpay" | "card" | "promptpay_direct" | "cod",
 *         attempt?: string }
 *
 * `attempt` asks for a NEW charge on the same order — a fresh QR after
 * the last expired, a retry after a decline — rather than a replay of
 * the first one (see ChargeInput.attempt). Omit it on the first try.
 * Returns (hosted link): { ok, providerChargeId, paymentUrl, extra }
 * Returns (in-page QR):  { ok, providerChargeId, orderNumber,
 *                          qr: { image, expiresAt } }
 * Returns (direct PromptPay): { ok, providerChargeId, orderNumber,
 *                          qr: { image }, direct: { accountName,
 *                          amountSatang } } — the order stays pending
 *                          until staff record the transfer.
 * Returns (cash on delivery): { ok, orderNumber, cod: { amountSatang } }
 *                          — only for an order placed as COD at
 *                          checkout/start; it stays pending until the
 *                          cash is collected.
 *
 * Two-step separation from /checkout/start lets the storefront show
 * a summary + address review before locking in the payment.
 *
 * ── Pay-by-orderNumber (#157) ───────────────────────────────────────
 * `orderNumber` is accepted as an alternative to `orderId` so the
 * order-status page can offer a "Complete payment" retry — the customer
 * who abandoned the Beam page only holds the order NUMBER (it's in
 * their URL and receipt email), never the internal id.
 *
 * ACCESS (v4.5.1): an order number is sequential, so paying BY NUMBER
 * needs the same proof as viewing the order (order-access.ts) — the
 * browser that placed it, the owning account, staff, or `email`. It
 * used to be an "accepted risk" that anyone could mint a link; the
 * real cost was that minting re-points the order's stored charge id,
 * so a stranger could disrupt a customer mid-payment. Refusals are the
 * same 404 as a missing order. `orderId` (an unguessable nanoid from
 * checkout/start) needs no further proof.
 */
import { error, json } from "@sveltejs/kit";
import { OrderService } from "$plugins/shop/order-service";
import {
  PUBLIC_PROVIDER_UNAVAILABLE_MESSAGE,
  diagnoseProviderConfig,
  providerConfigMessage,
  resolveProviderForMethod,
  resolveProviderForRequest,
} from "$plugins/shop/beam-config.server";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import { CartService } from "$plugins/shop/cart-service";
import { canViewOrder } from "$lib/server/shop/order-access";
import {
  RATE_LIMITED_BODY,
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  orderEmailThrottle,
  shopRateLimitsEnabled,
  rateLimitStore,
} from "$lib/server/shop/rate-limit";
import { cookieName } from "$lib/paraglide/runtime";
import { DEFAULT_LOCALE, localePath, toLocale } from "$lib/i18n";
import {
  PROMPTPAY_DIRECT,
  PromptpayDirectProvider,
} from "$plugins/shop/promptpay-direct";
import {
  COD_HOLD_MS,
  COD_METHOD,
  COD_PROVIDER,
  CodPaymentProvider,
  codRef,
} from "$plugins/shop/cod";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

/** How long a created charge stays payable (Beam: QR 30 min, link 60). */
const QR_HOLD_MS = 30 * 60 * 1000;
const LINK_HOLD_MS = 60 * 60 * 1000;

export const POST: RequestHandler = async ({
  request,
  platform,
  url,
  cookies,
  locals,
}) => {
  await requireShopEnabled(locals);
  // Checkout creates orders and initiates charges — the highest-value
  // state change in the app, and it had no provenance check at all
  // while the lower-stakes cart routes did.
  const originGuard = requireSameOrigin(request, url);
  if (originGuard) return originGuard;
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  // Each call can mint a charge and keep stock held for up to an hour —
  // cap it per client so a loop cannot hold the shelf hostage.
  if (
    shopRateLimitsEnabled(env) &&
    !(await hitRateLimit(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.checkoutPay,
      clientIp(request),
    ))
  ) {
    return json(RATE_LIMITED_BODY, { status: 429 });
  }

  const body = (await request.json().catch(() => null)) as {
    orderId?: string;
    orderNumber?: string;
    /** With `orderNumber`: proves access the way ?email= does. */
    email?: string;
    method?: string;
    attempt?: string;
  } | null;
  if (!body?.orderId && !body?.orderNumber) {
    throw error(400, "orderId or orderNumber required");
  }

  const orderSvc = new OrderService(env.DB);
  const order = body.orderId
    ? await orderSvc.getOrder(body.orderId)
    : await orderSvc.getOrderByNumber(body.orderNumber!);
  // An orderId is an unguessable nanoid handed out by checkout/start; an
  // order NUMBER is sequential, so paying by number needs the same proof
  // as viewing the order (v4.5.1) — otherwise anyone could re-point a
  // stranger's pending order at a new charge.
  if (
    !order ||
    (!body.orderId &&
      !(await canViewOrder({
        order,
        user: locals.user,
        email: body.email,
        cookies,
        secret: env.BETTER_AUTH_SECRET,
        throttle: orderEmailThrottle(env, request),
      })))
  ) {
    throw error(404, "Order not found");
  }
  if (order.status !== "pending") {
    return json(
      {
        ok: false,
        code: "ORDER_NOT_PENDING",
        message: `Order is ${order.status}, cannot charge`,
      },
      { status: 400 },
    );
  }

  // PR 7: cash on delivery is decided at checkout/start, because its fee
  // is part of the total. A COD order cannot switch to another method
  // here (the total would carry a fee for nothing), and another order
  // cannot switch to COD (it would skip the fee and the COD checks).
  const isCod = order.providerName === COD_PROVIDER;
  if (body.method === COD_METHOD && !isCod) {
    return json(
      {
        ok: false,
        code: "COD_NOT_SELECTED",
        message: "Cash on delivery is chosen when the order is placed.",
      },
      { status: 409 },
    );
  }
  if (isCod && body.method && body.method !== COD_METHOD) {
    return json(
      {
        ok: false,
        code: "COD_ORDER",
        message:
          "This order was placed as cash on delivery: pay the courier when it arrives.",
      },
      { status: 409 },
    );
  }

  // Per-METHOD provider routing (#160 E-3): the customer's chosen
  // method picks the provider — 'promptpay' → Beam, 'card' → Stripe
  // when configured (Beam hosted link otherwise, preserving the
  // pre-Stripe behaviour on unconfigured installs). Without a method
  // the order's stored provider wins — a payment retry must hit the
  // provider that may already hold a session for it.
  const provider = body.method
    ? await resolveProviderForMethod(env, body.method)
    : await resolveProviderForRequest(env, order.providerName ?? "beam");
  if (!provider && body.method === PROMPTPAY_DIRECT) {
    // Switched off, or no valid PromptPay ID / account name. Never fall
    // back to a gateway: the buyer chose a direct bank transfer.
    return json(
      {
        ok: false,
        code: "PROMPTPAY_DIRECT_UNAVAILABLE",
        message: "Direct PromptPay transfer is not available right now.",
      },
      { status: 503 },
    );
  }
  if (!provider) {
    // AUDIT F12: the message used to interpolate order.providerName
    // unconditionally, so a method-routed request (where the order's
    // stored name is irrelevant, and often NULL before any charge) read
    // "Payment provider 'null' is not configured" and pointed the
    // operator at Beam's env vars even when Stripe was the provider
    // actually attempted. Name what we TRIED to resolve, and list the
    // env vars for that provider.
    const attempted = body.method
      ? // resolveProviderForMethod routes 'card' → Stripe (Beam hosted
        // link as fallback) and everything else → Beam.
        body.method === "card"
        ? "stripe"
        : "beam"
      : (order.providerName ?? "beam");
    // #216: say WHICH credential is the problem — unset, saved but
    // undecryptable (a rotated BETTER_AUTH_SECRET), or set under a name
    // Khao Pad doesn't read — and point at the admin, not a redeploy.
    // Key names only, never values.
    const diagnosis = await diagnoseProviderConfig(env, attempted);
    const message = providerConfigMessage(attempted, body.method, diagnosis);
    // The detail (key names, the admin path) goes to the operator's log
    // only. This endpoint answers shoppers: the response carries a
    // neutral message and the code, which the storefront localizes.
    console.error(`[shop.pay] ${order.orderNumber}: ${message}`);
    return json(
      {
        ok: false,
        code: "PAYMENT_PROVIDER_NOT_CONFIGURED",
        message: PUBLIC_PROVIDER_UNAVAILABLE_MESSAGE,
      },
      { status: 503 },
    );
  }
  // Persist the routed provider on the order when it differs from the
  // stored one (checkout/start defaults to "beam"): the admin refund
  // action and any later webhook resolution dispatch on providerName —
  // refunding a Stripe charge through Beam can never work. Called only
  // AFTER a charge is successfully created: flipping the name before
  // the attempt would mislabel the order when the charge fails (and
  // the fallback provider, or a later retry, succeeds instead). The
  // settling webhook remains the FINAL authority — it re-stamps the
  // provider that actually took the money, covering the crossed-retry
  // case where an older session settles after a re-route.
  // Stock stays held for as long as the customer can pay (v4.6.0). A
  // hold is 15 min from checkout/start; Beam's QR lives 30 min and its
  // payment link 60. Best-effort: a failed extension must never block
  // the payment itself (markPaid copes with a lapsed hold).
  const holdUntil = async (ms: number) => {
    try {
      await new CartService(env.DB).extendOrderHolds(
        order.id,
        new Date(Date.now() + ms),
      );
    } catch (err) {
      console.warn(
        `[shop.pay] could not extend holds for ${order.orderNumber}:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
  };

  // The order must still HOLD its stock before a new charge is minted.
  // Holds lapse after 15 minutes; a customer coming back later used to
  // get a fresh charge for units the sweep had already given to someone
  // else (both orders then paid for one unit). Lapsed holds are re-taken
  // through the oversell-safe CAS; if the units are gone the order is
  // cancelled (releasing whatever it still held) and no charge is made.
  // Fails closed: a payment is never started on unknown stock.
  {
    const cartSvc = new CartService(env.DB);
    let held: Awaited<ReturnType<CartService["reacquireOrderHolds"]>>;
    try {
      held = await cartSvc.reacquireOrderHolds(order.id);
    } catch (err) {
      console.error(
        `[shop.pay] could not verify stock holds for ${order.orderNumber}:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
      return json(
        {
          ok: false,
          code: "STOCK_CHECK_FAILED",
          message: "Could not confirm stock for this order — try again.",
        },
        { status: 503 },
      );
    }
    if (!held.ok) {
      await orderSvc.markCancelled({
        orderId: order.id,
        reason: "Cancelled at payment: stock no longer available",
      });
      return json(
        {
          ok: false,
          code: "OUT_OF_STOCK",
          message:
            "Sorry — an item in this order sold out while it was unpaid. The order has been cancelled.",
        },
        { status: 409 },
      );
    }
  }

  // Stores the new charge (and the provider that minted it) only while
  // the order is still unpaid. If a payment webhook settled, or the
  // sweep cancelled, the order while this request was creating a
  // charge, the fresh QR / link must not be shown (paying it would
  // charge the customer twice) and the settled charge id must not be
  // overwritten.
  // 0058: also opens the attempt in the payment ledger (same batch).
  // `method` is known up front only for an in-page QR (PromptPay) and a
  // card-only Stripe session; a Beam hosted page lets the customer pick.
  const attachCharge = (providerChargeId: string, method: string | null) =>
    orderSvc.attachProviderCharge({
      orderId: order.id,
      providerChargeId,
      providerName: provider.name,
      method,
      attempt: chargeInput.attempt ?? null,
    });
  const settledMeanwhile = () =>
    json(
      {
        ok: false,
        code: "ORDER_NOT_PENDING",
        message: "This order is no longer awaiting payment.",
      },
      { status: 409 },
    );

  // Return URL: localized order page + ?payment=returned (#157). This
  // is an API route with no locale param, so the locale comes from the
  // Paraglide cookie (same pattern as the /cart redirect stub) — a
  // Thai customer now lands back on the THAI order page. The
  // ?payment=returned param is a UI hint that puts the page into its
  // "confirming payment" polling state; it carries no authority over
  // payment state — only the webhook writes `paid`.
  const locale = toLocale(cookies.get(cookieName) ?? DEFAULT_LOCALE);
  const returnUrl = `${url.origin}${localePath(
    locale,
    `/order/${order.orderNumber}`,
  )}?payment=returned`;

  const chargeInput = {
    orderId: order.id,
    // Beam sends this as `order.referenceId` and echoes it in every
    // webhook — the join key that lets the first payment webhook find
    // the order before a real charge id exists (#151).
    orderNumber: order.orderNumber,
    description: `${order.orderNumber} — ${order.items.length} item(s)`,
    amount: order.totalSatang,
    currency: "THB",
    customerEmail: order.email,
    returnUrl,
    metadata: { orderNumber: order.orderNumber },
    // Short opaque token only — it becomes part of an idempotency key.
    ...(typeof body.attempt === "string" &&
    /^[A-Za-z0-9-]{1,40}$/.test(body.attempt)
      ? { attempt: body.attempt }
      : {}),
  };

  // Cash on delivery: no charge to create. (Re)open the COD attempt and
  // keep the stock held until the cash is collected. Idempotent: the
  // attempt reference is stable per order.
  if (provider instanceof CodPaymentProvider) {
    if (!(await attachCharge(codRef(order.orderNumber), COD_METHOD))) {
      return settledMeanwhile();
    }
    await holdUntil(COD_HOLD_MS);
    return json({
      ok: true,
      orderNumber: order.orderNumber,
      cod: { amountSatang: order.totalSatang },
    });
  }

  // Direct PromptPay: the shop's own QR, no gateway. Nothing settles
  // this automatically; the order stays pending until staff record the
  // transfer (admin "Record payment"). No hosted-page fallback.
  if (provider instanceof PromptpayDirectProvider) {
    const qr = await provider.createQrCharge(chargeInput);
    if (!qr.ok) {
      return json(
        { ok: false, code: qr.code, message: qr.message },
        { status: 503 },
      );
    }
    if (!(await attachCharge(qr.providerChargeId, "promptpay"))) {
      return settledMeanwhile();
    }
    await holdUntil(provider.holdMs);
    return json({
      ok: true,
      providerChargeId: qr.providerChargeId,
      orderNumber: order.orderNumber,
      qr: { image: qr.qrImage },
      direct: {
        accountName: provider.accountName,
        amountSatang: order.totalSatang,
      },
    });
  }

  // In-page PromptPay QR (#156) — duck-typed: only when the storefront
  // asked for it AND the provider implements it. ANY failure (throw,
  // ok:false, missing method) falls through to the hosted payment-link
  // path below — the customer must never be stranded because QR failed.
  if (
    body.method === "promptpay" &&
    typeof provider.createQrCharge === "function"
  ) {
    try {
      const qr = await provider.createQrCharge(chargeInput);
      if (qr.ok) {
        // Persisted exactly like createCharge's providerChargeId — the
        // webhook route swaps in the settled charge id via markPaid.
        if (!(await attachCharge(qr.providerChargeId, "promptpay"))) {
          return settledMeanwhile();
        }
        await holdUntil(QR_HOLD_MS);
        return json({
          ok: true,
          providerChargeId: qr.providerChargeId,
          orderNumber: order.orderNumber,
          qr: { image: qr.qrImage, expiresAt: qr.qrExpiresAt },
        });
      }
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.pay] QR charge failed for ${order.orderNumber} (${qr.code}), falling back to hosted link`,
      );
    } catch (err) {
      // Contract says createQrCharge never throws, but a duck-typed
      // third-party provider might — swallow and fall back.
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.pay] QR charge threw for ${order.orderNumber}, falling back to hosted link:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
  }

  const charge = await provider.createCharge(chargeInput);

  if (!charge.ok) {
    return json(
      { ok: false, code: charge.code, message: charge.message },
      { status: 502 },
    );
  }

  if (
    !(await attachCharge(
      charge.providerChargeId,
      provider.name === "stripe" ? "card" : null,
    ))
  ) {
    return settledMeanwhile();
  }
  await holdUntil(LINK_HOLD_MS);

  return json({
    ok: true,
    providerChargeId: charge.providerChargeId,
    paymentUrl: charge.paymentUrl,
    extra: charge.extra,
  });
};
