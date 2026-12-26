import { dbErrorMessage } from "$lib/db-error";
/**
 * /admin/shop/orders/[id] — admin order detail + lifecycle actions.
 *
 * Actions:
 *   - fulfil (paid → fulfilled; C1: carrier + tracking + shipped email)
 *   - deliver (fulfilled → delivered)
 *   - refundPartial (any amount, records adjustment + provider refund)
 *   - refundFull (records + provider refund + status='refunded')
 *   - addNote (C2: free-text timeline note)
 *   - cancel (unpaid orders only: OrderService.markCancelled, the same
 *     path the pending-order expiry sweep uses; releases held stock)
 *   - returnTransition (C10: approve / reject / mark-received; the
 *     refund step rides the EXISTING refund action, which auto-flips a
 *     received return to refunded on success)
 */
import { background, type BackgroundPlatform } from "$lib/server/background";
import { error, fail, redirect } from "@sveltejs/kit";
import { nanoid } from "nanoid";
import { drizzle } from "drizzle-orm/d1";
import { inArray } from "drizzle-orm";
import {
  shopProductVariants,
  shopProducts,
  shopProductLocalizations,
} from "$plugins/shop/schema";
import { hasRole } from "$lib/server/auth/permissions";
import { payLinkOffered, payLinkUrl } from "$lib/server/shop/order-access";
import { DEFAULT_LOCALE } from "$lib/i18n";
import { logAudit } from "$lib/server/audit";
import { OrderService, orderHasBeenPaid } from "$plugins/shop/order-service";
import { ShopValidationError } from "$plugins/shop/service";
import { resolveProviderForRequest } from "$plugins/shop/beam-config.server";
import { parseBahtToSatang } from "$plugins/shop/money";
import { CARRIERS } from "$plugins/shop/carriers";
import { sendShippedEmail } from "$plugins/shop/email";
import { track, buildEventContext } from "$lib/server/analytics/track";
import { dispatchEvent } from "$lib/server/webhooks";
import type { ContentProvider } from "$lib/server/content/types";
import {
  isRefundDue,
  listOrderPayments,
  manualChargeId,
  resolveUnapplied,
  unappliedSatang,
} from "$plugins/shop/payment-ledger";
import { shopOrders, shopPaymentTransactions } from "$plugins/shop/schema-cart";
import { settleBeamPayment } from "$plugins/shop/beam-settle.server";
import { isOfflineProvider } from "$plugins/shop/promptpay-direct";
import { COD_METHOD, COD_PROVIDER, canFulfilUnpaid } from "$plugins/shop/cod";
import { recordCodCollection } from "$plugins/shop/cod.server";
import { eq } from "drizzle-orm";
import {
  listOrderPaymentEvents,
  logPaymentEvent,
} from "$plugins/shop/payment-events";
import * as m from "$lib/paraglide/messages";
import {
  countOrdersByEmail,
  orderNeighbours,
} from "$lib/server/shop/admin-orders";
import type { Actions, PageServerLoad } from "./$types";

/** OrderService wired to emit domain events (#113) via core webhooks. */
function orderServiceWithEvents(
  db: D1Database,
  content: ContentProvider,
  platform: BackgroundPlatform,
) {
  return new OrderService(db, {
    emitEvent: (event, payload) =>
      background(platform, dispatchEvent(content, { event, payload })),
  });
}

export const load: PageServerLoad = async ({
  locals,
  platform,
  params,
  url,
}) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins and super admins can access this area.");
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const svc = new OrderService(env.DB);
  const order = await svc.getOrder(params.id);
  if (!order) throw error(404, "Order not found");
  // `from` = the orders list query the operator came from, so previous /
  // next walk that list. Parsed by the list's own whitelist parser.
  const from = (url.searchParams.get("from") ?? "").slice(0, 500);
  const orm = drizzle(env.DB);
  const [
    events,
    returns,
    fulfillment,
    refundableSatang,
    payments,
    paymentEvents,
    unappliedOpen,
    slipsWaiting,
    neighbours,
    customerOrderCount,
  ] = await Promise.all([
    svc.listOrderEvents(params.id),
    svc.listReturns(params.id),
    svc.latestFulfillment(params.id),
    // Ledger-derived remaining balance (#110). Surfacing it in the UI
    // means staff see the same number the server enforces, instead of
    // discovering the cap only when a refund is rejected.
    svc.refundableSatang(params.id),
    // 0058/0059: payment attempts, unapplied money and gateway events.
    listOrderPayments(env.DB, params.id),
    listOrderPaymentEvents(env.DB, params.id, 30),
    unappliedSatang(env.DB, params.id),
    // 0060: transfer slips of this order waiting for staff.
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM shop_slip_checks
        WHERE order_id = ?1 AND status IN ('needs_review','mismatch','duplicate')`,
    )
      .bind(params.id)
      .first<{ n: number }>()
      .then((r) => r?.n ?? 0)
      .catch(() => 0),
    orderNeighbours(orm, from, params.id),
    countOrdersByEmail(orm, order.email),
  ]);

  // Line items carry historical SNAPSHOTS (title/sku/price), which is
  // what must stay on screen. But variantId is a non-null RESTRICT FK,
  // so every line always resolves back to a live product — resolve it
  // here so the snapshot title can LINK to the product editor. Two
  // extra queries, both keyed by primary key / indexed FK.
  const productByItemId = await resolveProductsForItems(
    env.DB,
    order.items.map((i) => ({ id: i.id, variantId: i.variantId })),
  );

  // Refund idempotency key (#110): minted per page render, echoed back
  // by the refund form. A double-click / double-submit replays the
  // same key → the service returns the original ledger row instead of
  // refunding twice.
  return {
    order,
    events,
    returns,
    fulfillment,
    refundableSatang,
    refundedSatang: order.totalSatang - refundableSatang,
    productByItemId,
    refundIdempotencyKey: nanoid(),
    // PR 4: "Record payment" dedupe nonce, minted per render — a double
    // submit records one payment, never two.
    recordPaymentNonce: nanoid(),
    // PR 7: cash on delivery ships before it is paid.
    cod:
      order.providerName === COD_PROVIDER
        ? {
            unpaid: canFulfilUnpaid(order),
            feeSatang: order.codFeeSatang ?? 0,
          }
        : null,
    slipsWaiting,
    // PR 8: "Copy pay link" — offered while the order awaits an online
    // payment (never for cash on delivery: the courier collects it).
    // The link itself is made on request (audit-logged), never rendered.
    payLink: payLinkOffered(order)
      ? {
          locales: await locals.content
            .getSettings()
            .then((s) => s.supportedLocales)
            .catch(() => [DEFAULT_LOCALE]),
        }
      : null,
    // Refunds of offline payments send no money (see promptpay-direct).
    offlineRefund: isOfflineProvider(order.providerName),
    // Whether a refund can go through at all: an online provider whose
    // keys are not set up here would only fail after the dialog.
    refundProviderReady:
      order.paidAt !== null && refundableSatang > 0
        ? isOfflineProvider(order.providerName) ||
          Boolean(
            await resolveProviderForRequest(
              env,
              order.providerName ?? "beam",
            ).catch(() => null),
          )
        : false,
    payments: payments.map((p) => ({
      id: p.id,
      kind: p.kind,
      provider: p.provider,
      method: p.method,
      providerRef: p.providerRef,
      providerChargeId: p.providerChargeId,
      reference: p.reference,
      status: p.status,
      amountSatang: p.amountSatang,
      note: p.note,
      createdAt: p.createdAt,
      processedAt: p.processedAt,
      resolvedAt: p.resolvedAt,
      resolutionNote: p.resolutionNote,
    })),
    paymentEvents,
    unappliedSatang: unappliedOpen,
    refundDue: isRefundDue(unappliedOpen),
    from,
    neighbours,
    customerOrderCount,
  };
};

/**
 * item id → { productId, title } for the order's line items.
 *
 * Lives here rather than in the shop service because it is a
 * presentation-layer join: the domain deliberately reads snapshots and
 * never needs the live product for an order.
 */
async function resolveProductsForItems(
  db: D1Database,
  items: Array<{ id: string; variantId: string }>,
): Promise<
  Record<string, { productId: string; title: string; mediaId: string | null }>
> {
  if (items.length === 0) return {};
  const orm = drizzle(db);
  const variantIds = [...new Set(items.map((i) => i.variantId))];
  const variants = await orm
    .select({
      id: shopProductVariants.id,
      productId: shopProductVariants.productId,
      mediaId: shopProductVariants.mediaId,
    })
    .from(shopProductVariants)
    .where(inArray(shopProductVariants.id, variantIds))
    .all();
  if (variants.length === 0) return {};

  const productIds = [...new Set(variants.map((v) => v.productId))];
  const [products, locs] = await Promise.all([
    orm
      .select({
        id: shopProducts.id,
        slug: shopProducts.slug,
        featuredMediaId: shopProducts.featuredMediaId,
      })
      .from(shopProducts)
      .where(inArray(shopProducts.id, productIds))
      .all(),
    orm
      .select({
        productId: shopProductLocalizations.productId,
        locale: shopProductLocalizations.locale,
        title: shopProductLocalizations.title,
      })
      .from(shopProductLocalizations)
      .where(inArray(shopProductLocalizations.productId, productIds))
      .all(),
  ]);
  const titleFor = (productId: string) => {
    const forId = locs.filter((l) => l.productId === productId);
    return (
      forId.find((l) => l.locale === "en")?.title ??
      forId[0]?.title ??
      products.find((p) => p.id === productId)?.slug ??
      ""
    );
  };
  const variantById = new Map(variants.map((v) => [v.id, v]));
  const out: Record<
    string,
    { productId: string; title: string; mediaId: string | null }
  > = {};
  for (const item of items) {
    const variant = variantById.get(item.variantId);
    if (!variant) continue;
    const productId = variant.productId;
    // Variant image first (what was actually bought), then the product's.
    const mediaId =
      variant.mediaId ??
      products.find((p) => p.id === productId)?.featuredMediaId ??
      null;
    out[item.id] = { productId, title: titleFor(productId), mediaId };
  }
  return out;
}

/** Methods staff can record by hand. */
const RECORDABLE_METHODS = new Set([
  "bank_transfer",
  "promptpay",
  "cash",
  "other",
]);

/** Stable ledger id for one form render: hex SHA-256 of order + nonce. */
async function manualTxId(orderId: string, nonce: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(`${orderId}:${nonce}`),
  );
  const hex = Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
  return `ptx_man_${hex.slice(0, 24)}`;
}

export const actions: Actions = {
  /**
   * PR 4: staff confirm money that arrived outside a gateway (a direct
   * PromptPay transfer, bank transfer, cash). Admin+, audit-logged.
   *
   * Writes a `manual` ledger row and marks the order paid through the
   * same settle path a webhook uses (one D1 batch, CAS on pending), so
   * receipts, stock and events behave the same. Only the exact order
   * total on a pending order; anything else is refused, not guessed.
   * Idempotent per form nonce: a replay finds its own row and succeeds
   * without a second payment.
   */
  recordPayment: async ({ request, locals, platform, params, url }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin")) {
      return fail(403, { recordError: "Forbidden" });
    }
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const method = String(form.get("method") ?? "");
    const amountStr = String(form.get("amount") ?? "").trim();
    // `slip:` references belong to verified transfer slips (unique per
    // slip, 0060); a typed one must never collide with them.
    const reference =
      String(form.get("reference") ?? "")
        .trim()
        .replace(/^slip:/i, "")
        .slice(0, 100) || null;
    const note =
      String(form.get("note") ?? "")
        .trim()
        .slice(0, 500) || null;
    const nonce = String(form.get("nonce") ?? "");
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(nonce)) {
      return fail(400, { recordError: m.shop_record_reload() });
    }
    if (!RECORDABLE_METHODS.has(method) && method !== COD_METHOD) {
      return fail(400, { recordError: m.shop_record_pick_method() });
    }
    const amount = parseBahtToSatang(amountStr);
    if (amount === null || amount <= 0) {
      return fail(400, { recordError: m.shop_record_bad_amount() });
    }

    const db = drizzle(env.DB);
    const order = await db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, params.id))
      .get();
    if (!order) throw error(404, "Order not found");

    // PR 7: cash collected by the courier. Same rules (pending, exact
    // total), recorded through the shared COD path so the Admin API and
    // this form can never record the same collection differently.
    if (method === COD_METHOD) {
      if (order.providerName !== COD_PROVIDER) {
        return fail(400, { recordError: m.shop_cod_record_not_cod() });
      }
      const res = await recordCodCollection(
        {
          env,
          content: locals.content,
          url,
          request,
          platform: platform as BackgroundPlatform | undefined,
        },
        {
          order,
          sourceRef: `staff:${nonce}`,
          amountSatang: amount,
          reference,
          note,
          createdBy: locals.user.id,
          via: "staff",
        },
      );
      if (!res.ok) {
        if (res.reason === "amount_mismatch") {
          return fail(400, {
            recordError: m.shop_record_amount_mismatch({
              total: (order.totalSatang / 100).toFixed(2),
            }),
          });
        }
        return fail(409, { recordError: m.shop_record_not_pending() });
      }
      if (res.created) {
        await logAudit(
          env.DB,
          locals.user.id,
          "order.payment_recorded",
          order.id,
          { transactionId: res.txId, method, amountSatang: amount, reference },
        );
      }
      return { paymentRecorded: true };
    }

    const txId = await manualTxId(order.id, nonce);
    const alreadyRecorded = async () =>
      !!(await db
        .select({ id: shopPaymentTransactions.id })
        .from(shopPaymentTransactions)
        .where(eq(shopPaymentTransactions.id, txId))
        .get());
    if (await alreadyRecorded()) return { paymentRecorded: true };

    if (order.financialStatus !== "pending") {
      return fail(409, { recordError: m.shop_record_not_pending() });
    }
    if (amount !== order.totalSatang) {
      return fail(400, {
        recordError: m.shop_record_amount_mismatch({
          total: (order.totalSatang / 100).toFixed(2),
        }),
      });
    }

    const paid = await settleBeamPayment(
      {
        env,
        content: locals.content,
        url,
        request,
        platform: platform as BackgroundPlatform | undefined,
      },
      order,
      manualChargeId(txId),
      {
        provider: "manual",
        method,
        manual: {
          txId,
          amountSatang: amount,
          reference,
          note,
          createdBy: locals.user.id,
        },
      },
    );
    if (!paid.justPaid) {
      // A webhook (or another tab) settled it first: nothing recorded.
      if (await alreadyRecorded()) return { paymentRecorded: true };
      return fail(409, { recordError: m.shop_record_not_pending() });
    }
    await logAudit(env.DB, locals.user.id, "order.payment_recorded", order.id, {
      transactionId: txId,
      method,
      amountSatang: amount,
      reference,
    });
    await logPaymentEvent(env.DB, {
      provider: "manual",
      source: "admin",
      eventType: "payment.recorded",
      providerChargeId: manualChargeId(txId),
      reference,
      amountSatang: amount,
      currency: "THB",
      orderId: order.id,
      transactionId: txId,
      outcome: "recorded",
      detail: `recorded by staff (${method})`,
    });
    return { paymentRecorded: true };
  },

  /**
   * 0059: mark an UNAPPLIED payment resolved (staff refunded it in the
   * gateway dashboard, or settled it with the customer). Admin+ (the
   * page's role), note required, audit-logged. Never touches the order's
   * axes or refund ledger; idempotent (a second submit finds nothing).
   */
  resolveUnapplied: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { paymentError: "Forbidden" });
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const txId = String(form.get("txId") ?? "").trim();
    const note = String(form.get("note") ?? "").trim();
    if (!note) {
      return fail(400, { paymentError: m.shop_pay_resolve_note_required() });
    }
    const resolved = txId
      ? await resolveUnapplied(env.DB, {
          orderId: params.id,
          txId,
          by: locals.user.id,
          note,
        })
      : false;
    if (!resolved) {
      return fail(404, { paymentError: m.shop_pay_resolve_not_found() });
    }
    await logAudit(
      env.DB,
      locals.user.id,
      "order.payment_unapplied_resolved",
      params.id,
      { transactionId: txId, note: note.slice(0, 500) },
    );
    await logPaymentEvent(env.DB, {
      provider: "admin",
      source: "admin",
      eventType: "unapplied.resolved",
      orderId: params.id,
      transactionId: txId,
      outcome: "recorded",
      detail: `resolved by staff: ${note}`,
    });
    return { paymentResolved: true };
  },

  fulfil: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    // C1: carrier preset + tracking number. Both optional — a merchant
    // hand-delivering an order can still mark it fulfilled.
    const carrierRaw = String(fd.get("carrier") ?? "").trim();
    const carrier = CARRIERS.some((c) => c.id === carrierRaw)
      ? carrierRaw
      : null;
    const trackingNumber =
      String(fd.get("trackingNumber") ?? "").trim() || null;

    const svc = orderServiceWithEvents(env.DB, locals.content, platform);
    const fulfillment = await svc.markFulfilled(params.id, {
      carrier,
      trackingNumber,
      actorEmail: locals.user.email,
    });
    if (!fulfillment) {
      return fail(400, {
        error: m.shop_admin_err_not_fulfillable(),
      });
    }
    await logAudit(env.DB, locals.user.id, "order.fulfilled", params.id, {
      carrier,
      trackingNumber,
    });
    // C1: shipped email with carrier + tracking link. Best-effort — a
    // Resend hiccup must not un-fulfil the order. notifiedAt records
    // the send so a later resubmit can tell it already went out.
    const order = await svc.getOrder(params.id);
    if (order) {
      const sent = await sendShippedEmail(env, order, fulfillment);
      if (sent) await svc.markFulfillmentNotified(fulfillment.id);
    }
    return { success: true, message: "Marked fulfilled" };
  },

  /**
   * PR 7: the courier could not collect (parcel refused or lost). Only an
   * unpaid COD order; releases its held stock like any cancellation.
   * Admin+, reason required, audit-logged.
   */
  cancelCod: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { codError: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { codError: "Platform not ready" });
    const fd = await request.formData();
    const reason = String(fd.get("reason") ?? "")
      .trim()
      .slice(0, 300);
    if (!reason) return fail(400, { codError: m.shop_cod_cancel_reason() });
    const order = await drizzle(env.DB)
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, params.id))
      .get();
    if (!order) throw error(404, "Order not found");
    if (!canFulfilUnpaid(order)) {
      return fail(409, { codError: m.shop_cod_cancel_not_open() });
    }
    const svc = orderServiceWithEvents(env.DB, locals.content, platform);
    const cancelled = await svc.markCancelled({
      orderId: order.id,
      reason: `Cash on delivery not collected: ${reason}`,
    });
    if (!cancelled) {
      return fail(409, { codError: m.shop_cod_cancel_not_open() });
    }
    await logAudit(env.DB, locals.user.id, "order.cod_cancelled", order.id, {
      reason,
    });
    return { codCancelled: true };
  },

  /**
   * PR 8: the order's pay link — its customer page carrying a signed
   * pay-link token (a different HMAC from the "placed in this browser"
   * cookie's proof). Opening
   * it while the order awaits payment lets the customer pay (or upload a
   * slip) without their email; once paid it proves nothing.
   */
  payLink: async ({ request, locals, platform, params, url }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { payLinkError: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { payLinkError: "Platform not ready" });
    if (!env.BETTER_AUTH_SECRET) {
      return fail(503, { payLinkError: m.shop_pay_link_unavailable() });
    }
    const fd = await request.formData();
    const order = await drizzle(env.DB)
      .select({
        id: shopOrders.id,
        orderNumber: shopOrders.orderNumber,
        financialStatus: shopOrders.financialStatus,
        providerName: shopOrders.providerName,
      })
      .from(shopOrders)
      .where(eq(shopOrders.id, params.id))
      .get();
    if (!order) throw error(404, "Order not found");
    if (!payLinkOffered(order)) {
      return fail(409, { payLinkError: m.shop_pay_link_not_pending() });
    }
    const supported = await locals.content
      .getSettings()
      .then((s) => s.supportedLocales)
      .catch(() => [DEFAULT_LOCALE]);
    const asked = String(fd.get("locale") ?? "");
    const locale = supported.includes(asked as never) ? asked : DEFAULT_LOCALE;
    const link = await payLinkUrl({
      origin: url.origin,
      locale,
      orderNumber: order.orderNumber,
      secret: env.BETTER_AUTH_SECRET,
    });
    await logAudit(env.DB, locals.user.id, "order.pay_link_created", order.id, {
      locale,
    });
    return { payLink: link };
  },

  deliver: async ({ locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const svc = orderServiceWithEvents(env.DB, locals.content, platform);
    await svc.markDelivered(params.id, { actorEmail: locals.user.email });
    await logAudit(env.DB, locals.user.id, "order.delivered", params.id, {});
    return { success: true, message: m.shop_order_delivered_toast() };
  },

  /**
   * Cancel an UNPAID order. Same service call as the pending-order
   * expiry sweep and the POS sync, so stock holds and discount usage
   * unwind identically. Paid orders are refused here: cancelling one
   * means refunding money first, which is the refund action's job.
   */
  cancel: async ({ locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const svc = orderServiceWithEvents(env.DB, locals.content, platform);
    const order = await svc.getOrder(params.id);
    if (!order) return fail(404, { error: m.shop_admin_err_order_not_found() });
    if (order.financialStatus !== "pending") {
      return fail(400, {
        error: m.shop_admin_err_cancel_unpaid_only(),
      });
    }
    const cancelled = await svc.markCancelled({
      orderId: params.id,
      reason: `Cancelled by staff (${locals.user.email})`,
    });
    if (!cancelled) {
      return fail(409, {
        error: m.shop_admin_err_cancel_changed(),
      });
    }
    await logAudit(env.DB, locals.user.id, "order.cancelled", params.id, {});
    return { success: true, message: "Order cancelled" };
  },

  /** C2: append a free-text staff note to the order timeline. */
  addNote: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const message = String(fd.get("message") ?? "").trim();
    if (!message) return fail(400, { error: m.shop_admin_err_note_empty() });
    const svc = new OrderService(env.DB);
    try {
      await svc.addOrderNote({
        orderId: params.id,
        message,
        actorEmail: locals.user.email,
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        return fail(400, { error: err.message });
      }
      throw err;
    }
    return { success: true, message: "Note added" };
  },

  /**
   * C10: return state transitions the admin drives directly —
   * approve / reject / mark received. The refund step is NOT here: it
   * rides the existing ?/refund action (real money must go through the
   * provider + ledger), which flips a received return to refunded on
   * success.
   */
  returnTransition: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const returnId = String(fd.get("returnId") ?? "").trim();
    const to = String(fd.get("to") ?? "").trim();
    if (!returnId || !["approved", "rejected", "received"].includes(to)) {
      return fail(400, { error: m.shop_admin_err_return_transition() });
    }
    const svc = new OrderService(env.DB);
    try {
      await svc.transitionReturn({
        returnId,
        to: to as "approved" | "rejected" | "received",
        actorEmail: locals.user.email,
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        return fail(400, { error: err.message });
      }
      throw err;
    }
    await logAudit(env.DB, locals.user.id, `return.${to}`, params.id, {
      returnId,
    });
    return { success: true, message: `Return ${to}` };
  },

  refund: async ({ request, locals, platform, params, url }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const amountStr = String(fd.get("amount") ?? "").trim();
    const kind = String(fd.get("kind") ?? "refund_partial") as
      "refund_full" | "refund_partial";
    const reason = String(fd.get("reason") ?? "").trim() || undefined;
    // #110: form-supplied idempotency key (minted in `load`). A resent
    // form replays the same key → single ledger row.
    const idempotencyKey =
      String(fd.get("idempotencyKey") ?? "").trim() || nanoid();

    const svc = orderServiceWithEvents(env.DB, locals.content, platform);
    const order = await svc.getOrder(params.id);
    if (!order) return fail(404, { error: m.shop_admin_err_order_not_found() });
    if (!orderHasBeenPaid(order)) {
      // Checked before the provider is called: an unpaid order may still
      // carry a charge id (QR charges store theirs at creation).
      return fail(400, {
        error: m.shop_admin_err_refund_unpaid(),
      });
    }
    if (!order.providerChargeId) {
      return fail(400, {
        error: m.shop_admin_err_refund_no_charge(),
      });
    }

    // Idempotency BEFORE the provider is called: a resubmitted form (a
    // double click, back + resubmit, a retry after a slow response)
    // carries the same key. Checking only after the provider call meant
    // the customer was refunded twice while the ledger booked once.
    const prior = await svc.findRefundByIdempotencyKey(idempotencyKey);
    if (prior) {
      return {
        success: true,
        message: `Refund already recorded (${prior.amountSatang / 100}฿)`,
      };
    }

    // Remaining refundable derives from the adjustments LEDGER in the
    // service (#110) — the guard is domain-owned now; this pre-check
    // exists only to fail fast before calling the provider.
    const refundable = await svc.refundableSatang(params.id);
    const priorRefundedSatang = order.totalSatang - refundable;
    const amount =
      kind === "refund_full" ? refundable : parseBahtToSatang(amountStr);
    if (amount === null || amount <= 0) {
      return fail(400, { error: m.shop_admin_err_refund_amount() });
    }
    if (refundable <= 0) {
      return fail(400, {
        error: m.shop_admin_err_refund_full({
          refunded: String(priorRefundedSatang / 100),
          total: String(order.totalSatang / 100),
        }),
      });
    }
    if (amount > refundable) {
      return fail(400, {
        error: m.shop_admin_err_refund_exceeds({
          refundable: String(refundable / 100),
          refunded: String(priorRefundedSatang / 100),
          total: String(order.totalSatang / 100),
        }),
      });
    }

    // Provider refund first — if it fails, don't record the adjustment.
    const provider = await resolveProviderForRequest(
      env,
      order.providerName ?? "beam",
    );
    if (!provider) {
      return fail(503, {
        error: m.shop_admin_err_refund_provider_missing({
          provider: String(order.providerName),
        }),
      });
    }
    // Provider capability check (#160 E-3): a provider that declares
    // partialRefunds:false gets refused up front instead of
    // round-tripping a guaranteed rejection. Beam declares NOTHING
    // here on purpose — its partial-refund support is METHOD-dependent
    // (card yes; PromptPay/e-wallet must refund in full, per
    // https://docs.beamcheckout.com/refunds/refunds-api) and we don't
    // know the charge's method, so the attempt goes through and Beam's
    // rejection is surfaced verbatim (with the card-only constraint
    // appended by beam.ts). Never silently rewrite a partial into a
    // full refund.
    if (
      amount < refundable &&
      provider.capabilities?.partialRefunds === false
    ) {
      return fail(400, {
        error: m.shop_admin_err_refund_no_partial({
          provider: provider.name,
          refundable: String(refundable / 100),
        }),
      });
    }
    // The provider dedupes on the same key, which also covers two
    // submissions racing past the ledger pre-check above.
    const refundResult = await provider.refund({
      providerChargeId: order.providerChargeId,
      amount,
      currency: "THB",
      reason,
      idempotencyKey,
    });
    if (!refundResult.ok) {
      return fail(502, {
        error: m.shop_admin_err_refund_failed({ reason: refundResult.message }),
      });
    }

    try {
      await svc.recordRefund({
        orderId: params.id,
        amountSatang: amount,
        reason,
        createdBy: locals.user.id,
        actorEmail: locals.user.email,
        kind,
        idempotencyKey,
        providerRefundId: refundResult.providerRefundId,
      });
    } catch (err) {
      // Domain guard (ledger cap / idempotency-key fingerprint
      // mismatch) — surface as a form error, not a 500.
      if (err instanceof ShopValidationError) {
        return fail(400, { error: err.message });
      }
      throw err;
    }
    await logAudit(env.DB, locals.user.id, "order.refunded", params.id, {
      amount,
      kind,
      providerRefundId: refundResult.providerRefundId,
    });
    // C10 hook: a refund issued while a return sits in 'received' IS
    // the return's refund step — flip the return (and the return_status
    // axis) instead of asking the admin to click a second button.
    try {
      const receivedReturn = (await svc.listReturns(params.id)).find(
        (r) => r.state === "received",
      );
      if (receivedReturn) {
        await svc.transitionReturn({
          returnId: receivedReturn.id,
          to: "refunded",
          actorEmail: locals.user.email,
        });
      }
    } catch (err) {
      // The refund itself succeeded — never surface a return-state
      // bookkeeping failure as a refund failure.
      // eslint-disable-next-line no-console
      console.error(
        `[admin.order] return refund-hook failed for ${params.id}:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
    // Fire refund analytics event. Admin action, so context uses the
    // admin's session id (event dashboards will filter by name only).
    background(
      platform,
      track(
        env.DB,
        "refund",
        {
          orderId: params.id,
          amountSatang: amount,
          kind: kind === "refund_full" ? "full" : "partial",
        },
        buildEventContext({
          url,
          request,
          sessionId: locals.user.id,
          userId: locals.user.id,
        }),
      ),
    );
    return {
      success: true,
      message: `Refund of ${amount / 100}฿ processed (${refundResult.providerRefundId})`,
    };
  },
};
