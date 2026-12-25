/**
 * What to do with a capture a gateway reports for an order (0059).
 *
 * The one rule: **record, never flip.** markPaid stays the only thing
 * that moves an order to paid. Money that does not fit the order is
 * written to the ledger as an `unapplied` row (refund due) instead of
 * being dropped into the worker log:
 *
 *   - wrong amount (checkSettlement refuses on amount) → unapplied, the
 *     order stays pending and payable;
 *   - paid after the order was cancelled (never paid) → unapplied;
 *   - a second, different capture on an already-paid order → unapplied.
 *
 * Refused WITHOUT recording: a currency mismatch (the amount's unit is
 * unknown, so it cannot be booked as satang) and a reference for another
 * order. Those are logged to the event table only.
 *
 * A capture on an already-paid order is only called "second" when it is
 * provably distinct from the settled one: a replay, the same charge id,
 * a capture the ledger already holds, or — for a payment link settled
 * without its charge id — the charge Beam reports behind that link, are
 * all duplicates. When the gateway cannot be asked right now, the caller
 * answers a retryable 503 (`retry: true`) instead of guessing: a false
 * "refund due" could make staff refund a real payment.
 */
import { checkSettlement } from "./beam-settle.server";
import { orderHasBeenPaid } from "./order-service";
import { hasCapture, recordUnapplied } from "./payment-ledger";
import type { shopOrders } from "./schema-cart";
import { unappliedNote } from "./unapplied-reason";

type ShopOrderRow = typeof shopOrders.$inferSelect;

export type CaptureOutcome = {
  outcome: "settled" | "duplicate" | "refused" | "recorded" | "error";
  detail: string;
  /** Order status after the decision. */
  orderStatus: string;
  transactionId?: string | null;
  /** True only when the caller should answer a retryable 5xx. */
  retry?: boolean;
};

type SettledOrder = {
  justPaid: boolean;
  status: string;
  financialStatus: string;
  paidAt: string | null;
  providerChargeId: string | null;
};

export async function applyCapture(opts: {
  d1: D1Database;
  order: ShopOrderRow;
  provider: string;
  /** Charge id, or the payment-link id when no charge id was reported. */
  captureId: string;
  reported: { amount?: number; currency?: string; referenceId?: string };
  method?: string | null;
  /** Runs markPaid (through the provider's settle path). */
  settle: () => Promise<SettledOrder>;
  /**
   * Is `captureId` the same payment as the one the order was settled
   * with (`storedRef`)? true / false, or null when that cannot be
   * determined right now (gateway unreachable).
   */
  sameAsSettled?: (storedRef: string) => Promise<boolean | null>;
}): Promise<CaptureOutcome> {
  const { d1, order, provider, captureId, reported } = opts;

  // 1. Unit or target wrong: refuse, never book.
  const unitOrTarget = checkSettlement(order, {
    currency: reported.currency,
    referenceId: reported.referenceId,
  });
  if (!unitOrTarget.ok) {
    return {
      outcome: "refused",
      detail: unitOrTarget.reason,
      orderStatus: order.status,
    };
  }

  // `detail` is the English diagnostic for the event log; `note` is the
  // code stored on the ledger row and rendered in the admin's language.
  const record = async (reason: string, note: string, amount: number) => {
    if (!captureId) {
      // No key to dedupe on: recording would double-count replays.
      return {
        outcome: "error" as const,
        detail: `${reason}; no capture id to record it under`,
        orderStatus: order.status,
      };
    }
    const txId = await recordUnapplied(d1, {
      orderId: order.id,
      provider,
      captureId,
      amountSatang: amount,
      method: opts.method ?? null,
      reason: note,
    });
    return {
      outcome: txId ? ("recorded" as const) : ("duplicate" as const),
      detail: txId ? reason : `${reason} (already recorded)`,
      orderStatus: order.status,
      transactionId: txId,
    };
  };

  // 2. Wrong amount: the money is real but does not pay this order.
  const amountCheck = checkSettlement(order, { amount: reported.amount });
  if (!amountCheck.ok) {
    return record(
      `unapplied: ${amountCheck.reason}`,
      unappliedNote("amount_mismatch", {
        reported: reported.amount ?? 0,
        total: order.totalSatang,
      }),
      reported.amount ?? 0,
    );
  }

  const amount = reported.amount ?? order.totalSatang;
  const paid = await opts.settle();
  if (paid.justPaid) {
    return { outcome: "settled", detail: "paid", orderStatus: paid.status };
  }

  // 3. The order can no longer take money and was never paid.
  if (!orderHasBeenPaid(paid)) {
    const r = await record(
      `unapplied: paid after the order was ${paid.financialStatus}`,
      unappliedNote("not_payable", { status: paid.financialStatus }),
      amount,
    );
    return { ...r, orderStatus: paid.status };
  }

  // 4. Already paid. Same payment, or a second one?
  const stored = paid.providerChargeId ?? "";
  if (!captureId || captureId === stored) {
    return {
      outcome: "duplicate",
      detail: "already paid with this payment",
      orderStatus: paid.status,
    };
  }
  if (await hasCapture(d1, { orderId: order.id, provider, captureId })) {
    return {
      outcome: "duplicate",
      detail: "capture already in the ledger",
      orderStatus: paid.status,
    };
  }
  const same = opts.sameAsSettled ? await opts.sameAsSettled(stored) : false;
  if (same === true) {
    return {
      outcome: "duplicate",
      detail: "same payment as the settled one",
      orderStatus: paid.status,
    };
  }
  if (same === null) {
    return {
      outcome: "error",
      detail:
        "capture on a paid order could not be compared with the settled payment; retry",
      orderStatus: paid.status,
      retry: true,
    };
  }
  const r = await record(
    "unapplied: second payment on an already-paid order",
    unappliedNote("second_payment"),
    amount,
  );
  return { ...r, orderStatus: paid.status };
}
