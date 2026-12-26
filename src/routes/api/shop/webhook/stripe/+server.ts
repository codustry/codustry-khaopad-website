/**
 * POST /api/shop/webhook/stripe — Stripe checkout webhook (#160 E-3).
 *
 * Mirrors the Beam route's shape with Stripe's mechanics:
 *   - Signature: `Stripe-Signature` header, `t=...,v1=...` HMAC-SHA256
 *     hex over `${t}.${rawBody}`, verified (constant-time, 5-minute
 *     replay window) inside StripePaymentProvider.verifyWebhook.
 *   - Only `checkout.session.completed` confirms money → markPaid.
 *     Everything else normalizes to "pending" and is acknowledged —
 *     an expired session is NOT a failure (the customer can mint a
 *     fresh session from the order page), so nothing here cancels.
 *
 * Order matching reuses the Beam route's two-step lookup: by
 * provider_charge_id first (checkout stored the session id cs_...;
 * retries after markPaid match the swapped-in payment_intent), then by
 * order number via `client_reference_id` — the pre-payment join key,
 * exactly like Beam's referenceId. On markPaid the session's
 * payment_intent (pi_...) is persisted over the session id because
 * refunds need it.
 *
 * Logging carries order numbers and event types only — never customer
 * email or addresses (no-PII policy, same as the Beam route).
 */
import { background } from "$lib/server/background";
import { flushConversions } from "$lib/server/marketing/conversions";
import { json } from "@sveltejs/kit";
import { resolveProviderForRequest } from "$plugins/shop/beam-config.server";
import { OrderService } from "$plugins/shop/order-service";
import { ShopValidationError } from "$plugins/shop/service";
import { sendOrderReceipt } from "$plugins/shop/email";
import { notifyNewOrder } from "$plugins/shop/notify";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import {
  shopOrderAdjustments,
  shopOrders,
  shopPaymentTransactions,
} from "$plugins/shop/schema-cart";
import { track, buildEventContext } from "$lib/server/analytics/track";
import { dispatchEvent } from "$lib/server/webhooks";
import { findOrderForWebhook } from "../beam/lookup";
import { applyCapture } from "$plugins/shop/payment-capture.server";
import { settledProvider } from "$plugins/shop/payment-ledger";
import {
  logPaymentEvent,
  sanitizeStripePayload,
} from "$plugins/shop/payment-events";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const POST: RequestHandler = async ({
  request,
  platform,
  url,
  locals,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) return json({ ok: false, code: "NO_PLATFORM" }, { status: 503 });

  const provider = await resolveProviderForRequest(env, "stripe");
  if (!provider) {
    return json(
      { ok: false, code: "PROVIDER_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  const signature = request.headers.get("stripe-signature") ?? "";
  const rawBody = await request.text();

  const verified = await provider.verifyWebhook(rawBody, signature);
  if (!verified.ok) {
    // eslint-disable-next-line no-console
    console.warn(
      `[shop.webhook] stripe verify failed: ${verified.code} ${verified.message}`,
    );
    return json({ ok: false, code: verified.code }, { status: 400 });
  }

  // Anything that isn't a paid session or a refund — same
  // acknowledge-don't-bounce policy as Beam: a signed-but-unfamiliar
  // event must never make Stripe retry-storm.
  if (verified.status !== "succeeded" && verified.status !== "refunded") {
    // eslint-disable-next-line no-console
    console.log(
      `[shop.webhook] stripe event '${verified.eventType || "?"}' status ${verified.status} — no-op`,
    );
    return json({ ok: true, orderStatus: verified.status });
  }

  const db = drizzle(env.DB);
  const order = await findOrderForWebhook(
    {
      providerChargeId: verified.providerChargeId,
      referenceId: verified.referenceId,
    },
    {
      byProviderChargeId: (id) =>
        db
          .select()
          .from(shopOrders)
          .where(eq(shopOrders.providerChargeId, id))
          .limit(1)
          .get(),
      byOrderNumber: (orderNumber) =>
        db
          .select()
          .from(shopOrders)
          .where(eq(shopOrders.orderNumber, orderNumber))
          .limit(1)
          .get(),
    },
  );
  if (!order) {
    if (!verified.providerChargeId && !verified.referenceId) {
      // Signed and well-formed but with no join key — retrying can
      // never help, so 200 to stop Stripe's retries.
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.webhook] stripe event '${verified.eventType || "?"}' has no session/payment_intent or client_reference_id — acknowledged without action`,
      );
      return json({ ok: true, orderStatus: verified.status, matched: false });
    }
    if (verified.status === "refunded") {
      // A refund for an order we can't find will never become findable
      // by retrying — the join key (payment_intent) is persisted at
      // markPaid, long before any refund can exist. Acknowledge.
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.webhook] stripe charge.refunded matched no order (pi/ch lookup) — acknowledged without action`,
      );
      return json({ ok: true, orderStatus: "refunded", matched: false });
    }
    // The webhook can beat attachProviderCharge (Stripe fires fast on
    // test cards). 5xx so Stripe RETRIES — same reasoning as Beam.
    return json({ ok: false, code: "ORDER_NOT_FOUND_YET" }, { status: 503 });
  }

  const orderSvc = new OrderService(env.DB, {
    emitEvent: (event, payload) =>
      background(platform, dispatchEvent(locals.content, { event, payload })),
  });

  // Dashboard/API refunds (`charge.refunded`) — mirrors the Beam
  // route's refund.* handling: dedupe by the provider refund id
  // (re_...), record keyed `stripe:refund:<re_id>`, cap at the
  // remaining refundable balance.
  if (verified.status === "refunded") {
    const refundId = verified.providerRefundId;
    if (refundId) {
      const existing = await db
        .select({ id: shopOrderAdjustments.id })
        .from(shopOrderAdjustments)
        .where(eq(shopOrderAdjustments.providerRefundId, refundId))
        .limit(1)
        .get();
      if (existing) {
        return json({ ok: true, orderStatus: "refunded", replayed: true });
      }
    }
    const remaining = await orderSvc.refundableSatang(order.id);
    // Newer Stripe API versions omit the `refunds` list from the
    // charge object, leaving no per-refund amount — fall back to the
    // cumulative `amount_refunded` minus what the ledger already
    // holds. Either way the record is capped at the remaining balance.
    const cumulative = (
      verified.raw as {
        data?: { object?: { amount_refunded?: number } };
      }
    )?.data?.object?.amount_refunded;
    // AUDIT F4 — SILENT MONEY ERROR in the old delta calculation.
    //
    // It computed `recordedSoFar = order.totalSatang - remaining`,
    // i.e. the WHOLE ledger's refund sum, and subtracted that from
    // Stripe's `amount_refunded`. But amount_refunded is cumulative AT
    // STRIPE ONLY, so any refund booked through another path (a Tonbab
    // POS refund, a manual admin goodwill adjustment) inflated
    // recordedSoFar and shrank the delta. Worked example: order 10,000
    // satang; admin books a 2,000 goodwill refund outside Stripe; a
    // 3,000 dashboard refund then fires charge.refunded with
    // amount_refunded:3000 → recordedSoFar 2,000 → delta 1,000 → the
    // ledger under-books by 2,000 satang, permanently and silently.
    //
    // Fix: subtract only the STRIPE-ATTRIBUTABLE refund sum — the rows
    // `amount_refunded` already counts. A row is Stripe-attributable
    // when EITHER marker says so:
    //   - provider_refund_id is a Stripe refund id (`re_...`), or
    //   - idempotency_key carries this route's `stripe:refund:` prefix
    //     (also written by the admin refund action for Stripe orders).
    // The key-prefix arm matters because on newer API versions there is
    // no re_ id to persist, so those rows would otherwise be invisible
    // to the next event's delta and each refund would re-book the full
    // cumulative amount. Rows from other paths (a Tonbab POS refund, a
    // manual admin credit) match neither marker and are correctly
    // excluded. Inline rather than in order-service.ts because this is
    // Stripe-specific reconciliation, not domain logic.
    const ledgerRows = await db
      .select({
        amountSatang: shopOrderAdjustments.amountSatang,
        providerRefundId: shopOrderAdjustments.providerRefundId,
        idempotencyKey: shopOrderAdjustments.idempotencyKey,
      })
      .from(shopOrderAdjustments)
      .where(eq(shopOrderAdjustments.orderId, order.id))
      .all();
    const stripeRecordedSoFar = ledgerRows
      .filter(
        (r) =>
          (typeof r.providerRefundId === "string" &&
            r.providerRefundId.startsWith("re_")) ||
          (typeof r.idempotencyKey === "string" &&
            r.idempotencyKey.startsWith("stripe:refund:")),
      )
      .reduce((sum, r) => sum + Math.abs(r.amountSatang), 0);
    const delta =
      typeof cumulative === "number"
        ? cumulative - stripeRecordedSoFar
        : remaining;
    const amountSatang = Math.min(verified.amount ?? delta, remaining);
    if (amountSatang <= 0) {
      return json({ ok: true, orderStatus: "refunded", replayed: true });
    }
    // AUDIT F5 — the idempotency key must vary per refund event.
    //
    // With no re_ id (exactly the newer-API case F4's fallback
    // handles) the key used to collapse to
    // `stripe:refund:<providerChargeId>`, which is CONSTANT per order.
    // Two genuine partial dashboard refunds then produced the SAME key
    // with DIFFERENT amounts: the second tripped recordRefund's
    // body-fingerprint check, threw ShopValidationError, was
    // caught-and-200'd below, and was permanently lost — Stripe never
    // retries a 200.
    //
    // Every real Stripe event envelope carries a unique per-event `id`
    // (evt_...), so key on that when the refund id is absent. Distinct
    // events then get distinct keys (both refunds recorded), while a
    // genuine REDELIVERY reuses its evt id and still dedupes as a
    // replay — at-least-once idempotency is preserved.
    //
    // Preference order: re_ id (most specific, and shared with the
    // admin refund path for echo dedupe) → evt id → charge id. The
    // charge-id arm is the last resort for a payload carrying neither
    // id; it is order-constant, so it can still collapse a second
    // refund, but by then we have no varying identifier at all and a
    // 503 loop would be worse than one logged ShopValidationError.
    const eventId = (verified.raw as { id?: unknown } | undefined)?.id;
    const refundKey =
      refundId ||
      (typeof eventId === "string" && eventId
        ? `evt:${eventId}`
        : order.providerChargeId || order.id);
    try {
      await orderSvc.recordRefund({
        orderId: order.id,
        amountSatang,
        reason: "Stripe-initiated refund",
        kind: amountSatang >= remaining ? "refund_full" : "refund_partial",
        idempotencyKey: `stripe:refund:${refundKey}`,
        providerRefundId: refundId,
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        // Ledger already caught up (concurrent admin refund or a
        // replayed key). Retrying can never help — acknowledge.
        // eslint-disable-next-line no-console
        console.warn(
          `[shop.webhook] stripe refund for ${order.orderNumber} not recorded: ${err.message}`,
        );
      } else {
        throw err;
      }
    }
    return json({ ok: true, orderStatus: "refunded" });
  }

  // Signed, but still checked (parity with Beam): a session whose amount
  // or client_reference_id doesn't match this order must not mark it
  // paid — e.g. a session minted before the order's total changed, or a
  // crossed retry. 200 so Stripe doesn't retry a payload that will never
  // match. 0059: money that arrived but does not fit (wrong amount, paid
  // after cancel, a second session on a paid order) is RECORDED as
  // unapplied — never applied (payment-capture.server.ts).
  const sessionId =
    (verified.raw as { data?: { object?: { id?: unknown } } } | undefined)?.data
      ?.object?.id ?? null;
  let settled: Awaited<ReturnType<typeof orderSvc.markPaid>> | null = null;
  const capture = await applyCapture({
    d1: env.DB,
    order,
    provider: "stripe",
    captureId: verified.providerChargeId,
    reported: {
      amount: verified.amount,
      referenceId: verified.referenceId,
      currency: verified.currency,
    },
    method: "card",
    settle: async () => {
      settled = await orderSvc.markPaid({
        orderId: order.id,
        // Persist the payment_intent over the session id checkout stored —
        // refunds need pi_..., not cs_.... On the rare event without one,
        // keep whatever is already stored.
        providerChargeId:
          verified.providerChargeId || (order.providerChargeId ?? ""),
        // Sessions are card-only (stripe.ts pins payment_method_types).
        provider: "stripe",
        method: "card",
      });
      return settled;
    },
    sameAsSettled: async (storedRef) => {
      // The same session redelivered with a payment_intent we stored
      // differently, or two distinct payment_intents.
      if (typeof sessionId === "string" && sessionId) {
        const row = await db
          .select({ id: shopPaymentTransactions.id })
          .from(shopPaymentTransactions)
          .where(
            and(
              eq(shopPaymentTransactions.orderId, order.id),
              eq(shopPaymentTransactions.status, "succeeded"),
              eq(shopPaymentTransactions.providerRef, sessionId),
            ),
          )
          .limit(1)
          .get();
        if (row) return true;
      }
      if (
        storedRef.startsWith("pi_") &&
        verified.providerChargeId.startsWith("pi_")
      ) {
        return false;
      }
      // Settled by someone else (Beam, staff-recorded, slip, COD): a
      // Stripe capture is a different payment by definition. "Unknown"
      // here would 503 every redelivery and the double payment would
      // never be booked as refund due.
      const owner = await settledProvider(env.DB, {
        orderId: order.id,
        ref: storedRef,
      });
      if (owner !== null && owner !== "stripe") return false;
      return null;
    },
  });
  await logPaymentEvent(env.DB, {
    provider: "stripe",
    source: "webhook",
    eventType: verified.eventType || null,
    providerChargeId: verified.providerChargeId || null,
    reference: verified.referenceId ?? null,
    amountSatang: verified.amount ?? null,
    currency: verified.currency ?? null,
    orderId: order.id,
    transactionId: capture.transactionId ?? null,
    outcome: capture.outcome,
    detail: capture.detail,
    payload: sanitizeStripePayload(verified.raw),
  });
  if (capture.retry) {
    return json({ ok: false, code: "CAPTURE_UNCLASSIFIED" }, { status: 503 });
  }
  const paid = settled as Awaited<ReturnType<typeof orderSvc.markPaid>> | null;
  if (
    !paid ||
    (capture.outcome !== "settled" && capture.outcome !== "duplicate")
  ) {
    console.error(
      `[shop.webhook] stripe '${verified.eventType || "?"}' for ${order.orderNumber} not applied: ${capture.detail}`,
    );
    return json({
      ok: true,
      orderStatus: capture.orderStatus,
      settled: false,
      ...(capture.outcome === "recorded" ? { unapplied: true } : {}),
    });
  }
  // The SETTLING provider is the source of truth for providerName. A
  // crossed retry (Stripe session minted → customer retries with
  // PromptPay, order re-stamped beam → then completes the still-open
  // Stripe session) would otherwise leave a Stripe payment_intent on
  // an order labelled beam — and the admin refund action dispatches on
  // providerName, guaranteeing a wrong-provider 4xx.
  // 0059: only for the capture that actually paid the order — a second
  // payment recorded as unapplied must not relabel it.
  if (
    (order.providerName ?? "stripe") !== "stripe" &&
    (paid.justPaid || paid.providerChargeId === verified.providerChargeId)
  ) {
    await db
      .update(shopOrders)
      .set({ providerName: "stripe", updatedAt: new Date().toISOString() })
      .where(eq(shopOrders.id, order.id));
  }
  // Receipt + operator notification: winner-only via markPaid's CAS
  // flag so Stripe retries never re-send. Both best-effort — a Resend
  // or LINE hiccup must never fail the webhook.
  if (paid.justPaid) {
    background(
      platform,
      sendOrderReceipt(env, paid).catch(() => {
        /* email module already logs failures */
      }),
    );
    // Consent-gated server-side conversions, off the webhook's path.
    background(platform, flushConversions(env, { orderId: paid.id }));
    background(
      platform,
      (async () => {
        const settings = await locals.content.getSettings().catch(() => null);
        await notifyNewOrder(env, paid, {
          notifyEmail: settings?.shopNotifyEmail ?? null,
        });
      })().catch(() => {
        /* notify module already logs failures */
      }),
    );
  }
  // Money on an order that is no longer payable (expired / cancelled):
  // markPaid ignored it — say so loudly, like the Beam settle path.
  if (!paid.justPaid && paid.status !== "paid") {
    console.error(
      `[shop.webhook] PAYMENT ON ${paid.status.toUpperCase()} ORDER ${paid.orderNumber}: Stripe reports it paid — refund or reinstate it`,
    );
  }
  // Purchase analytics — winner-only, like Beam: Stripe redelivers
  // events (any non-2xx or timeout), and every redelivery used to record
  // another purchase. The Beam route joins the funnel through the
  // ordered cart's session id; card checkouts route through the same
  // storefront, so reuse would be identical — kept simpler here (order
  // id as session fallback) until funnel reports need the join.
  if (!paid.justPaid) return json({ ok: true, orderStatus: "succeeded" });
  await track(
    env.DB,
    "purchase",
    {
      orderId: paid.id,
      orderNumber: paid.orderNumber,
      totalSatang: paid.totalSatang,
      itemCount: paid.items.reduce((s, i) => s + i.quantity, 0),
    },
    buildEventContext({
      url,
      request,
      sessionId: paid.id,
      userId: paid.userId ?? null,
      locale: "en",
    }),
  );

  return json({ ok: true, orderStatus: "succeeded" });
};
