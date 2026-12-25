/**
 * Payment transactions ledger (0058) — one row per attempt to take money
 * for an order.
 *
 * Rules:
 *   - `OrderService.markPaid` stays the ONLY thing that decides an order
 *     is paid. This module never flips an order; it supplies the SQL that
 *     markPaid (and attachProviderCharge) run in the SAME D1 batch as
 *     their order update. A D1 batch is one transaction, so the ledger
 *     and the order can never disagree, and every ledger statement is
 *     guarded on the order update having actually happened.
 *   - One pending row per order (partial unique index). Opening a new
 *     attempt marks the older pending one `cancelled` ("superseded") in
 *     the same batch. Money can still arrive on a superseded attempt, so
 *     a cancelled (or failed) row may still become `succeeded`.
 *   - A row only ever moves pending → failed when it is still pending,
 *     so a `failed` event arriving after the success (out of order) is a
 *     no-op.
 *   - Integer satang only. Fees are never computed here (NULL = unknown).
 */
import { and, asc, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import {
  shopPaymentTransactions,
  type ShopPaymentTransaction,
} from "./schema-cart";

/** Payment methods stored on rows and on `shop_orders.payment_method`. */
export const PAYMENT_METHODS = [
  "promptpay",
  "card",
  "truemoney",
  "linepay",
  "shopeepay",
  "mobile_banking",
  "bank_transfer",
  "cash",
  "other",
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

/**
 * Beam `paymentMethodType` → our method. Unknown types return null:
 * "we don't know" is stored as NULL, never guessed.
 */
export function methodFromBeamType(type: unknown): PaymentMethod | null {
  if (typeof type !== "string") return null;
  switch (type.toUpperCase()) {
    case "QR_PROMPT_PAY":
    case "PROMPT_PAY":
    case "PROMPTPAY":
      return "promptpay";
    case "CARD":
    case "CARD_TOKEN":
    case "CARD_INSTALLMENTS":
      return "card";
    case "TRUEMONEY":
    case "TRUE_MONEY":
      return "truemoney";
    case "LINE_PAY":
    case "LINEPAY":
    case "RABBIT_LINE_PAY":
      return "linepay";
    case "SHOPEEPAY":
    case "SHOPEE_PAY":
      return "shopeepay";
    case "MOBILE_BANKING":
      return "mobile_banking";
    default:
      return null;
  }
}

/**
 * The method a Beam webhook / charge payload reports, when it reports
 * one (`paymentMethod.paymentMethodType`, or a flat `paymentMethodType`).
 */
export function methodFromBeamPayload(raw: unknown): PaymentMethod | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as {
    paymentMethodType?: unknown;
    paymentMethod?: { paymentMethodType?: unknown } | unknown;
  };
  const nested =
    r.paymentMethod && typeof r.paymentMethod === "object"
      ? (r.paymentMethod as { paymentMethodType?: unknown }).paymentMethodType
      : undefined;
  return methodFromBeamType(nested ?? r.paymentMethodType);
}

/**
 * SQL guard: the order is still pending and now points at `ref` — true
 * inside attachProviderCharge's batch only when its order update landed.
 * Binds: ?1 = order id, ?2 = provider ref.
 */
const ATTACHED_GUARD = `EXISTS (SELECT 1 FROM shop_orders
   WHERE id = ?1 AND financial_status = 'pending' AND provider_charge_id = ?2)`;

/**
 * Statements that record a new attempt, appended to attachProviderCharge's
 * batch AFTER its order update. Idempotent per (order, provider, ref): a
 * double-submitted /pay that Beam replays with the same charge id keeps
 * one row.
 */
export function openAttemptStatements(
  d1: D1Database,
  input: {
    orderId: string;
    provider: string;
    providerRef: string;
    method: string | null;
    attempt: string | null;
    now: string;
  },
): D1PreparedStatement[] {
  const { orderId, provider, providerRef, method, attempt, now } = input;
  return [
    // 1. Supersede any other pending attempt on this order.
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET status = 'cancelled', processed_at = ?4, updated_at = ?4
          WHERE order_id = ?1 AND status = 'pending'
            AND NOT (provider = ?3 AND provider_ref = ?2)
            AND ${ATTACHED_GUARD}`,
      )
      .bind(orderId, providerRef, provider, now),
    // 2. The same attempt re-attached after being superseded is current again.
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET status = 'pending', processed_at = NULL, updated_at = ?4,
                method = COALESCE(?5, method)
          WHERE order_id = ?1 AND provider = ?3 AND provider_ref = ?2
            AND status = 'cancelled'
            AND ${ATTACHED_GUARD}`,
      )
      .bind(orderId, providerRef, provider, now, method),
    // 3. Otherwise record it. Amount and reference come from the order
    //    row itself, so they are exactly what was sent to the gateway.
    d1
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, method, provider_ref, reference,
            status, amount_satang, currency, attempt, created_at, updated_at)
         SELECT ?5, o.id, 'charge', ?3, ?6, ?2, o.order_number,
                'pending', o.total_satang, 'THB', ?7, ?4, ?4
           FROM shop_orders o
          WHERE o.id = ?1 AND o.financial_status = 'pending'
            AND o.provider_charge_id = ?2
            AND NOT EXISTS (SELECT 1 FROM shop_payment_transactions
                             WHERE order_id = ?1 AND provider = ?3
                               AND provider_ref = ?2)`,
      )
      .bind(
        orderId,
        providerRef,
        provider,
        now,
        `ptx_${nanoid()}`,
        method,
        attempt,
      ),
  ];
}

/**
 * SQL guard: THIS markPaid call flipped the order (its paid_at and charge
 * id are the ones it wrote). Binds: ?1 = order id, ?2 = charge id,
 * ?3 = now.
 */
const FLIPPED_GUARD = `EXISTS (SELECT 1 FROM shop_orders
   WHERE id = ?1 AND financial_status = 'paid'
     AND paid_at = ?3 AND provider_charge_id = ?2)`;

/**
 * Statements markPaid runs in the same batch, right after its CAS flip.
 * Every one is guarded on the flip having happened in this batch, so a
 * replayed webhook (CAS no-op) changes nothing here either.
 *
 *   A. mark the attempt that was paid `succeeded` — matched by the
 *      captured charge id first, then by the ref the order pointed at
 *      before the flip (a payment link whose charge id we learn only
 *      now). Pending, superseded and failed rows all qualify: money can
 *      land on any of them;
 *   B. if no row matched (an order created before the ledger, or an
 *      attempt never recorded), insert one succeeded row from the order;
 *   C. close any other pending attempt (`cancelled`);
 *   D. copy the succeeded row's method onto the order.
 */
export function settleStatements(
  d1: D1Database,
  input: {
    orderId: string;
    providerChargeId: string;
    /** provider_charge_id the order held before the flip. */
    previousRef: string | null;
    /** Settling provider, when the caller knows it. */
    provider: string | null;
    method: string | null;
    now: string;
  },
): D1PreparedStatement[] {
  const { orderId, providerChargeId, previousRef, provider, method, now } =
    input;
  return [
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET status = 'succeeded',
                provider_charge_id = COALESCE(NULLIF(?2, ''), provider_charge_id, provider_ref),
                method = COALESCE(?6, method),
                processed_at = ?3, updated_at = ?3
          WHERE id = (
                SELECT id FROM shop_payment_transactions
                 WHERE order_id = ?1 AND kind = 'charge'
                   AND status IN ('pending', 'cancelled', 'failed')
                   AND (?5 IS NULL OR provider = ?5)
                   AND ((?2 <> '' AND (provider_ref = ?2 OR provider_charge_id = ?2))
                        OR provider_ref = ?4)
                 ORDER BY (?2 <> '' AND (provider_ref = ?2 OR provider_charge_id = ?2)) DESC,
                          created_at DESC
                 LIMIT 1)
            AND ${FLIPPED_GUARD}`,
      )
      .bind(orderId, providerChargeId, now, previousRef, provider, method),
    d1
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, method, provider_ref,
            provider_charge_id, reference, status, amount_satang, currency,
            created_at, processed_at, updated_at)
         SELECT ?4, o.id, 'charge', COALESCE(?5, o.provider_name, 'unknown'),
                ?6, NULLIF(?2, ''), NULLIF(?2, ''), o.order_number,
                'succeeded', o.total_satang, 'THB', ?3, ?3, ?3
           FROM shop_orders o
          WHERE o.id = ?1
            AND ${FLIPPED_GUARD}
            AND NOT EXISTS (SELECT 1 FROM shop_payment_transactions
                             WHERE order_id = ?1 AND status = 'succeeded')`,
      )
      .bind(
        orderId,
        providerChargeId,
        now,
        `ptx_${nanoid()}`,
        provider,
        method,
      ),
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET status = 'cancelled', processed_at = ?3, updated_at = ?3
          WHERE order_id = ?1 AND status = 'pending'
            AND ${FLIPPED_GUARD}`,
      )
      .bind(orderId, providerChargeId, now),
    d1
      .prepare(
        `UPDATE shop_orders
            SET payment_method = COALESCE(
                  (SELECT method FROM shop_payment_transactions
                    WHERE order_id = ?1 AND status = 'succeeded'
                      AND method IS NOT NULL
                    ORDER BY processed_at DESC LIMIT 1),
                  payment_method)
          WHERE id = ?1 AND ${FLIPPED_GUARD}`,
      )
      .bind(orderId, providerChargeId, now),
  ];
}

/**
 * The gateway says an attempt is dead (failed / expired / cancelled).
 * Only a still-pending row changes, so an out-of-order `failed` after
 * the success is a no-op. Never touches the order: it stays payable.
 * Returns true when a row changed.
 */
export async function markAttemptFailed(
  d1: D1Database,
  input: { orderId: string; ref: string; provider?: string | null },
): Promise<boolean> {
  if (!input.ref) return false;
  const now = new Date().toISOString();
  const res = await d1
    .prepare(
      `UPDATE shop_payment_transactions
          SET status = 'failed', processed_at = ?3, updated_at = ?3
        WHERE order_id = ?1 AND status = 'pending'
          AND (?4 IS NULL OR provider = ?4)
          AND (provider_ref = ?2 OR provider_charge_id = ?2)`,
    )
    .bind(input.orderId, input.ref, now, input.provider ?? null)
    .run();
  return ((res.meta as { changes?: number } | undefined)?.changes ?? 0) > 0;
}

/** Every ledger row of an order, oldest first. */
export async function listOrderPayments(
  d1: D1Database,
  orderId: string,
): Promise<ShopPaymentTransaction[]> {
  return drizzle(d1)
    .select()
    .from(shopPaymentTransactions)
    .where(eq(shopPaymentTransactions.orderId, orderId))
    .orderBy(
      asc(shopPaymentTransactions.createdAt),
      asc(shopPaymentTransactions.id),
    )
    .all();
}

/** Succeeded rows for many orders at once (the admin API serializer). */
export async function listSucceededPayments(
  d1: D1Database,
  orderIds: string[],
): Promise<ShopPaymentTransaction[]> {
  if (orderIds.length === 0) return [];
  return drizzle(d1)
    .select()
    .from(shopPaymentTransactions)
    .where(
      and(
        inArray(shopPaymentTransactions.orderId, orderIds),
        eq(shopPaymentTransactions.status, "succeeded"),
      ),
    )
    .orderBy(
      asc(shopPaymentTransactions.processedAt),
      asc(shopPaymentTransactions.id),
    )
    .all();
}

/** Σ succeeded rows for an order, in satang. */
export async function paidSatang(
  d1: D1Database,
  orderId: string,
): Promise<number> {
  const row = await drizzle(d1)
    .select({
      total: sql<number | null>`SUM(${shopPaymentTransactions.amountSatang})`,
    })
    .from(shopPaymentTransactions)
    .where(
      and(
        eq(shopPaymentTransactions.orderId, orderId),
        eq(shopPaymentTransactions.status, "succeeded"),
      ),
    )
    .get();
  return row?.total ?? 0;
}
