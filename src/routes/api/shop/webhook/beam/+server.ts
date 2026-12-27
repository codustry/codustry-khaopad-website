/**
 * POST /api/shop/webhook/beam — Beam charge status webhook.
 *
 * Beam posts here on every charge state transition. Real payloads are
 * FLAT (#151) — {chargeId, referenceId, status, amount, currency} —
 * with the event name in the `X-Beam-Event` header, which we read and
 * hand to verifyWebhook. We verify the HMAC-SHA256 signature
 * (constant-time) and dispatch:
 *   - succeeded → OrderService.markPaid
 *   - failed (incl. expired / cancelled / voided attempts) → logged
 *     only; the order stays payable (v4.6.0)
 *   - refunded → recorded via a separate admin-triggered path
 *   - pending (incl. any unknown/novel status) → log + 200 no-op, so
 *     a signed-but-unfamiliar event never triggers a Beam retry storm
 *
 * Order matching is two-step (see ./lookup.ts): by provider_charge_id
 * first, then by the order number Beam echoes as `referenceId` —
 * checkout stored the payment-LINK id, so the first payment webhook's
 * real chargeId can only join via referenceId. On markPaid we persist
 * that real chargeId into provider_charge_id so refunds (and webhook
 * retries) have the actual charge id, not the link id.
 *
 * Signature header: `X-Beam-Signature`. Never trust the body without
 * verifying — Beam includes a signature specifically to prevent
 * spoofed cancellations that would release inventory.
 *
 * ── Refund events ───────────────────────────────────────────────────
 * Per https://docs.beamcheckout.com/webhook-event-types, "refunded"
 * NEVER appears as a charge status. Refunds arrive as separate
 * `refund.succeeded` / `refund.failed` events whose payload is
 * {refundId, chargeId, referenceId, amount, status, refundReason, …}.
 * Those are branched on EVENT NAME before the charge-status switch —
 * a refund.succeeded body normalizes to status "succeeded" and would
 * otherwise be misread as a payment. Ledger idempotency is keyed
 * `beam:refund:<refundId>`, plus a providerRefundId dedupe so an
 * admin-initiated refund (already recorded under the form nonce) is
 * not double-counted when Beam echoes it back.
 */
import { background } from "$lib/server/background";
import { json } from "@sveltejs/kit";
import { resolveProviderForRequest } from "$plugins/shop/beam-config.server";
import { OrderService } from "$plugins/shop/order-service";
import { settleBeamPayment } from "$plugins/shop/beam-settle.server";
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import {
  shopOrderAdjustments,
  shopOrders,
  shopPaymentTransactions,
} from "$plugins/shop/schema-cart";
import { dispatchEvent } from "$lib/server/webhooks";
import { ShopValidationError } from "$plugins/shop/service";
import { recordWebhookReceived } from "$plugins/shop/payment-health.server";
import {
  adoptCaptureId,
  markAttemptFailed,
  methodFromBeamPayload,
  resolveUnapplied,
  settledProvider,
} from "$plugins/shop/payment-ledger";
import { applyCapture } from "$plugins/shop/payment-capture.server";
import {
  logPaymentEvent,
  sanitizeBeamPayload,
} from "$plugins/shop/payment-events";
import type { PaymentEventOutcome } from "$plugins/shop/schema-cart";
import { findOrderForWebhook } from "./lookup";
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

  const provider = await resolveProviderForRequest(env, "beam");
  if (!provider) {
    return json(
      { ok: false, code: "PROVIDER_NOT_CONFIGURED" },
      { status: 503 },
    );
  }

  const signature = request.headers.get("x-beam-signature") ?? "";
  // The event name rides in a request header, not the body (#151).
  const eventName = request.headers.get("x-beam-event") ?? undefined;
  const rawBody = await request.text();

  const verified = await provider.verifyWebhook(rawBody, signature, eventName);
  if (!verified.ok) {
    // eslint-disable-next-line no-console
    console.warn(
      `[shop.webhook] beam verify failed: ${verified.code} ${verified.message}`,
    );
    return json({ ok: false, code: verified.code }, { status: 400 });
  }

  // Admin payment health: a VERIFIED webhook arrived (v4.6.0).
  await recordWebhookReceived(env, "beam");

  // 0059: every decision on a VERIFIED event goes to the gateway event
  // log (unsigned requests are not logged, so they can't flood it).
  // Best-effort and PII-free (whitelisted payload fields only).
  const rawLinkId = (verified.raw as { paymentLinkId?: unknown } | undefined)
    ?.paymentLinkId;
  const linkId = typeof rawLinkId === "string" ? rawLinkId : "";
  const logEvent = (e: {
    outcome: PaymentEventOutcome;
    orderId?: string | null;
    transactionId?: string | null;
    detail?: string;
  }) =>
    logPaymentEvent(env.DB, {
      provider: "beam",
      source: "webhook",
      eventType: verified.eventType || null,
      providerChargeId: verified.providerChargeId || linkId || null,
      reference: verified.referenceId ?? null,
      amountSatang: verified.amount ?? null,
      currency: verified.currency ?? null,
      payload: sanitizeBeamPayload(verified.raw),
      ...e,
    });

  // Pending covers the initial state AND any unknown/novel status the
  // adapter normalized (#151). Nothing to do either way — 200 before
  // the order lookup so an unmatchable-but-signed event can't 503-loop.
  if (verified.status === "pending") {
    // eslint-disable-next-line no-console
    console.log(
      `[shop.webhook] beam event '${verified.eventType || "?"}' status pending — no-op`,
    );
    await logEvent({ outcome: "ignored", detail: "status pending" });
    return json({ ok: true, orderStatus: "pending" });
  }

  // Two-step match: real charge id first (populated after the first
  // markPaid), then the order number Beam echoes as referenceId (the
  // only key the FIRST payment webhook shares with checkout, which
  // stored the payment-link id). Logic lives in ./lookup.ts for tests.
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
    if (verified.status === "failed") {
      // A dead attempt (failed / expired / cancelled) moves no money and
      // changes nothing on the order even when it matches — a 503 here
      // would only make Beam retry an event we would ignore anyway.
      // eslint-disable-next-line no-console
      console.log(
        `[shop.webhook] beam '${verified.eventType || "?"}' status failed for an unknown order — acknowledged without action`,
      );
      await logEvent({
        outcome: "unmatched",
        detail: "dead attempt, no order",
      });
      return json({ ok: true, orderStatus: "failed", matched: false });
    }
    if (!verified.providerChargeId && !verified.referenceId) {
      // Signed and well-formed but carrying no join key at all —
      // retrying can never help, so 200 to stop Beam's retries.
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.webhook] beam event '${verified.eventType || "?"}' has no chargeId or referenceId — acknowledged without action`,
      );
      await logEvent({ outcome: "unmatched", detail: "no join key" });
      return json({ ok: true, orderStatus: verified.status, matched: false });
    }
    // Webhook can arrive before attachProviderCharge lands (Beam
    // async redirect flow, network reorder). Return 5xx so Beam
    // RETRIES — a 200 here would silently swallow the succeeded
    // event and leave the order pending forever with the customer
    // charged. Beam's retry cadence (a few minutes) gives
    // attachProviderCharge time to land.
    await logEvent({
      outcome: "unmatched",
      detail: "order not found yet; 503 for redelivery",
    });
    return json({ ok: false, code: "ORDER_NOT_FOUND_YET" }, { status: 503 });
  }

  // #113: lifecycle transitions inside the service emit domain events
  // (order.paid / order.cancelled / order.refunded) through the core
  // webhook dispatcher. Fire-and-forget — a slow subscriber must never
  // delay Beam's 200.
  const orderSvc = new OrderService(env.DB, {
    emitEvent: (event, payload) =>
      background(platform, dispatchEvent(locals.content, { event, payload })),
  });

  // Refund lifecycle events — branched BEFORE the charge-status
  // switch (see module docblock): the payload `status` here is the
  // REFUND's, so a refund.succeeded would otherwise fall into the
  // "succeeded" case and be marked as a payment. Belt and braces: a
  // body carrying a refundId is a refund payload even if the
  // X-Beam-Event header was dropped by a proxy — routing it off the
  // header alone would let exactly that markPaid misread through
  // (CAS no-op, refund silently lost).
  // AUDIT F3 — the old guard was `startsWith("refund.") || providerRefundId`,
  // which leaked one case: header dropped AND refundId absent or "".
  // BeamWebhookBody.refundId is optional and unvalidated, so "" is
  // falsy; a refund.succeeded body normalizes to status "succeeded"
  // and fell straight into `case "succeeded"` → markPaid. On an
  // already-paid order the CAS no-ops, so the customer isn't harmed —
  // but the REFUND IS SILENTLY SWALLOWED (never written to the ledger)
  // and Beam gets a 200, so it never retries. On a pending order it
  // would mark the order PAID off a refund event.
  //
  // Fix, in two layers:
  //  1. Widen the fingerprint. A body carrying `refundReason` is a
  //     refund payload per Beam's documented refund shape
  //     ({refundId, chargeId, referenceId, amount, status,
  //     refundReason}), as is one whose status is a refund state.
  //  2. Backstop with a RETRYABLE 503 below when the header is missing
  //     and the body carries no fingerprint at all. Guessing is what
  //     caused the bug; a 503 makes Beam redeliver (headers included)
  //     instead of us silently mis-routing money.
  const rawBody_ = verified.raw as
    | { refundReason?: unknown; refundId?: unknown; status?: unknown }
    | undefined;
  const bodyStatus =
    typeof rawBody_?.status === "string" ? rawBody_.status.toLowerCase() : "";
  const looksLikeRefundBody =
    Boolean(verified.providerRefundId) ||
    // Non-empty refundId even if the adapter didn't surface it.
    (typeof rawBody_?.refundId === "string" && rawBody_.refundId.length > 0) ||
    typeof rawBody_?.refundReason === "string" ||
    bodyStatus.startsWith("refund");
  const eventType = verified.eventType ?? "";
  if (eventType.startsWith("refund.") || looksLikeRefundBody) {
    if (verified.status !== "succeeded") {
      // refund.failed (or a novel refund state): the ledger records
      // only settled money. The admin sees the failure in Beam's
      // dashboard; log without PII and acknowledge.
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.webhook] beam '${verified.eventType}' for ${order.orderNumber} (refund ${verified.providerRefundId ?? "?"}) status ${verified.status} — no ledger change`,
      );
      await logEvent({
        outcome: "ignored",
        orderId: order.id,
        detail: `refund status ${verified.status}`,
      });
      return json({ ok: true, orderStatus: verified.status, refund: true });
    }
    const refundId = verified.providerRefundId;
    // Dedupe by provider refund id FIRST: an admin-initiated refund
    // was already recorded (under the form-nonce idempotency key) and
    // persisted this same providerRefundId — the webhook is its echo.
    if (refundId) {
      const existing = await db
        .select({ id: shopOrderAdjustments.id })
        .from(shopOrderAdjustments)
        .where(eq(shopOrderAdjustments.providerRefundId, refundId))
        .limit(1)
        .get();
      if (existing) {
        await logEvent({
          outcome: "duplicate",
          orderId: order.id,
          detail: "refund already recorded",
        });
        return json({ ok: true, orderStatus: "refunded", replayed: true });
      }
    }
    // 0059: a refund of an UNAPPLIED capture (money that never paid the
    // order) is not an order refund: it resolves that unapplied row and
    // must not touch the order's refund ledger or balance. Matched by
    // the refunded charge id; resolved only when the refund covers it.
    if (verified.providerChargeId) {
      const unapplied = await db
        .select({
          id: shopPaymentTransactions.id,
          amountSatang: shopPaymentTransactions.amountSatang,
          resolvedAt: shopPaymentTransactions.resolvedAt,
        })
        .from(shopPaymentTransactions)
        .where(
          and(
            eq(shopPaymentTransactions.orderId, order.id),
            eq(shopPaymentTransactions.provider, "beam"),
            eq(shopPaymentTransactions.status, "unapplied"),
            eq(
              shopPaymentTransactions.providerChargeId,
              verified.providerChargeId,
            ),
          ),
        )
        .limit(1)
        .get();
      if (unapplied) {
        const covers =
          verified.amount === undefined ||
          verified.amount >= unapplied.amountSatang;
        const resolved =
          covers &&
          (await resolveUnapplied(env.DB, {
            orderId: order.id,
            txId: unapplied.id,
            by: "beam-webhook",
            note: `Refunded via Beam (refund ${refundId ?? "?"})`,
          }));
        await logEvent({
          outcome: resolved ? "recorded" : "duplicate",
          orderId: order.id,
          transactionId: unapplied.id,
          detail: resolved
            ? "refund of an unapplied capture: resolved"
            : covers
              ? "unapplied capture already resolved"
              : `partial refund ${verified.amount} of unapplied ${unapplied.amountSatang}: left open`,
        });
        return json({ ok: true, orderStatus: order.status, unapplied: true });
      }
    }
    // AUDIT F5 — the idempotency key must not collapse distinct
    // refunds. When refundId is absent the old key fell back to
    // `beam:refund:<providerChargeId>`, which is CONSTANT per order:
    // two genuine partial refunds produced the SAME key with DIFFERENT
    // amounts, so the second hit recordRefund's body-fingerprint check,
    // threw ShopValidationError, got caught-and-200'd below, and was
    // permanently lost — Beam never retries a 200.
    //
    // Beam's payload carries no per-event id to key on (unlike Stripe's
    // event `id`), so there is nothing safe to substitute. Fail loudly
    // and RETRYABLY instead of silently mis-recording: a redelivery may
    // carry the refundId, and a persistent failure is visible to an
    // operator who can reconcile in the Beam dashboard.
    if (!refundId) {
      // eslint-disable-next-line no-console
      console.warn(
        `[shop.webhook] beam refund event for ${order.orderNumber} carries no refundId — cannot key the ledger safely (a charge-id key would collapse distinct partial refunds); returning 503 for redelivery`,
      );
      await logEvent({
        outcome: "error",
        orderId: order.id,
        detail: "refund without refundId; 503 for redelivery",
      });
      return json({ ok: false, code: "REFUND_ID_MISSING" }, { status: 503 });
    }
    const remaining = await orderSvc.refundableSatang(order.id);
    // The event's amount is authoritative for Beam-initiated refunds;
    // cap at the ledger's remaining balance so a replay/echo can never
    // push the ledger past the order total.
    const amountSatang = Math.min(verified.amount ?? remaining, remaining);
    if (amountSatang <= 0) {
      await logEvent({
        outcome: "duplicate",
        orderId: order.id,
        detail: "nothing left to refund",
      });
      return json({ ok: true, orderStatus: "refunded", replayed: true });
    }
    try {
      await orderSvc.recordRefund({
        orderId: order.id,
        amountSatang,
        reason: "Beam-initiated refund",
        kind: amountSatang >= remaining ? "refund_full" : "refund_partial",
        // Guaranteed non-empty by the guard above — no charge-id
        // fallback, which would collapse distinct partial refunds
        // onto one key (audit F5).
        idempotencyKey: `beam:refund:${refundId}`,
        providerRefundId: refundId,
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        // Ledger already caught up (concurrent admin refund or a
        // replayed key). Retrying can never help — acknowledge.
        // eslint-disable-next-line no-console
        console.warn(
          `[shop.webhook] beam refund for ${order.orderNumber} not recorded: ${err.message}`,
        );
      } else {
        throw err;
      }
    }
    await logEvent({
      outcome: "recorded",
      orderId: order.id,
      detail: `refund ${amountSatang} recorded`,
    });
    return json({ ok: true, orderStatus: "refunded" });
  }

  // AUDIT F3 layer 2 — money-moving events REQUIRE the event header.
  //
  // By here the body carries no refund fingerprint, but the header is
  // also gone, so we cannot actually tell a `charge.succeeded` from a
  // `refund.succeeded` whose refundId/refundReason were absent. The
  // pre-fix code guessed "payment", which is the unsafe guess: it
  // marks orders paid off refund events and swallows refunds with a
  // 200 that stops Beam retrying.
  //
  // 503 instead — Beam RETRIES, and a retry that carries the header
  // resolves correctly. A transport that permanently strips the header
  // surfaces as loud, visible retry failure (an operator can fix the
  // proxy) rather than as silently wrong books. Deliberately NOT
  // applied to the pending path, which no-ops before the lookup and
  // moves no money either way.
  // A failed / expired / cancelled event is exempt: charge or refund,
  // its handling is the same log-and-200, so there is nothing to guess.
  if (!eventType && verified.status !== "failed") {
    // eslint-disable-next-line no-console
    console.warn(
      `[shop.webhook] beam webhook for ${order.orderNumber} arrived without X-Beam-Event and carries no refund fingerprint — refusing to guess payment vs refund; returning 503 for redelivery`,
    );
    await logEvent({
      outcome: "error",
      orderId: order.id,
      detail: "missing X-Beam-Event; 503 for redelivery",
    });
    return json({ ok: false, code: "MISSING_EVENT_HEADER" }, { status: 503 });
  }

  switch (verified.status) {
    case "succeeded": {
      // Signed, but still checked: a webhook whose amount or reference
      // doesn't match this order must not mark it paid (v4.6.0). 0059:
      // money that arrived but does not fit (wrong amount, paid after
      // cancel, a second payment) is RECORDED as unapplied — never
      // applied — and Beam still gets its 200 (no retry storm). See
      // payment-capture.server.ts.
      const captureId = verified.providerChargeId || linkId;
      const result = await applyCapture({
        d1: env.DB,
        order,
        provider: "beam",
        captureId,
        reported: {
          amount: verified.amount,
          referenceId: verified.referenceId,
          currency: verified.currency,
        },
        method: methodFromBeamPayload(verified.raw),
        // A link event without a charge id settles under the LINK id,
        // never under whatever the order points at now: that may be a
        // newer attempt (a QR that superseded the link) the customer
        // never paid, and refunds would go to it. The charge id is
        // adopted when its own event arrives (sameAsSettled below).
        settle: () =>
          settleBeamPayment(
            { env, content: locals.content, url, request, platform },
            order,
            verified.providerChargeId || linkId,
            { method: methodFromBeamPayload(verified.raw) },
          ),
        // A capture reported only by its link: the charge behind it, so
        // a payment already settled by that charge's own event (maybe on
        // another attempt row) is a duplicate, not a second payment.
        resolveChargeId:
          verified.providerChargeId || !linkId
            ? undefined
            : async () => {
                if (!provider.getChargeStatus) return null;
                const status = await provider.getChargeStatus(linkId);
                if (!status.ok || status.kind !== "link") return null;
                return status.status === "succeeded" && status.chargeId
                  ? status.chargeId
                  : null;
              },
        // A payment link settled before its charge id was known stores
        // the LINK id; ask Beam which charge is behind it.
        sameAsSettled: async (storedRef, captureId) => {
          if (!storedRef) return null;
          // Settled by someone else (staff-recorded, slip, COD, Stripe):
          // a Beam capture is a different payment by definition, and
          // Beam would only 404 the stored ref — retrying forever and
          // never booking the double payment as refund due.
          const owner = await settledProvider(env.DB, {
            orderId: order.id,
            ref: storedRef,
          });
          if (owner !== null && owner !== "beam") return false;
          if (!provider.getChargeStatus) return null;
          const status = await provider.getChargeStatus(storedRef);
          if (!status.ok) return null;
          if (status.kind === "charge") return false;
          if (status.kind === "link" && status.chargeId) {
            if (status.chargeId !== captureId) return false;
            await adoptCaptureId(env.DB, {
              orderId: order.id,
              fromRef: storedRef,
              chargeId: status.chargeId,
            });
            return true;
          }
          return null;
        },
      });
      await logEvent({
        outcome: result.outcome,
        orderId: order.id,
        transactionId: result.transactionId ?? null,
        detail: result.detail,
      });
      if (result.outcome === "refused" || result.outcome === "recorded") {
        console.error(
          `[shop.webhook] beam '${verified.eventType}' for ${order.orderNumber} not applied: ${result.detail}`,
        );
      }
      if (result.retry) {
        return json(
          { ok: false, code: "CAPTURE_UNCLASSIFIED" },
          { status: 503 },
        );
      }
      if (result.outcome !== "settled" && result.outcome !== "duplicate") {
        return json({
          ok: true,
          orderStatus: result.orderStatus,
          settled: false,
          ...(result.outcome === "recorded" ? { unapplied: true } : {}),
        });
      }
      break;
    }
    case "failed": {
      // 0058: the attempt's ledger row (if still pending) becomes
      // `failed`. A link event carries the link id instead of a charge
      // id. Out of order (failed after succeeded) this is a no-op.
      const changed = await markAttemptFailed(env.DB, {
        orderId: order.id,
        ref: verified.providerChargeId || linkId,
        provider: "beam",
      });
      await logEvent({
        outcome: "failed",
        orderId: order.id,
        detail: changed ? "attempt marked failed" : "no pending attempt",
      });
      // A failed charge does NOT cancel the order (v4.6.0). The customer
      // can still pay it — a declined card retried on the hosted page,
      // a fresh QR after the first expired — and markPaid ignores money
      // landing on a cancelled order, so cancelling here turned a retry
      // into "charged, order cancelled, stock released". Unpaid orders
      // are released by the reservation sweep instead.
      console.log(
        `[shop.webhook] beam '${verified.eventType}' failed for ${order.orderNumber} — left pending for retry`,
      );
      break;
    }
    case "refunded": {
      // DEFENSIVE ONLY: per the official event list
      // (https://docs.beamcheckout.com/webhook-event-types) a charge
      // status is never "refunded" — refunds arrive as refund.* events
      // handled above. Kept so a novel/undocumented payload degrades
      // to the old remaining-balance recording instead of being lost.
      const remaining = await orderSvc.refundableSatang(order.id);
      if (remaining > 0) {
        try {
          await orderSvc.recordRefund({
            orderId: order.id,
            amountSatang: remaining,
            reason: "Beam-initiated refund",
            kind: "refund_full",
            // AUDIT F5: charge-id keying is only safe here because this
            // branch records the FULL remaining balance — it is
            // by construction a once-per-order operation (a second
            // delivery finds remaining === 0 and skips), so unlike the
            // refund.* path there are no distinct amounts to collapse.
            // Suffixed `:full` to keep it in a separate key namespace
            // from the refundId-keyed rows above.
            idempotencyKey: `beam:refund:${
              verified.providerChargeId || order.providerChargeId || order.id
            }:full`,
          });
        } catch (err) {
          if (err instanceof ShopValidationError) {
            // Ledger already caught up (concurrent admin refund, or a
            // replayed key from an earlier partial state). Retrying
            // can never help — acknowledge instead of 500-looping.
            // eslint-disable-next-line no-console
            console.warn(
              `[shop.webhook] beam refund echo for ${order.orderNumber} not recorded: ${err.message}`,
            );
          } else {
            throw err;
          }
        }
      }
      break;
    }
    // "pending" is acknowledged before the order lookup — by here the
    // status union has narrowed to succeeded | failed | refunded.
  }

  return json({ ok: true, orderStatus: verified.status });
};
