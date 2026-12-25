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
/** What staff typed in "Record payment". Integer satang only. */
export type ManualPaymentInput = {
  txId: string;
  amountSatang: number;
  reference: string | null;
  note: string | null;
  createdBy: string;
  /**
   * Ledger `provider` of the row. Default "manual"; a cash-on-delivery
   * collection is "cod" (PR 7), so the order keeps its COD identity.
   */
  provider?: string;
};

/** The order's provider_charge_id for a manual payment. */
export function manualChargeId(txId: string): string {
  return `manual:${txId}`;
}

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
    /**
     * A payment staff recorded by hand (PR 4 "Record payment"). B then
     * inserts this `manual` row instead of a gateway `charge` row.
     */
    manual?: ManualPaymentInput | null;
  },
): D1PreparedStatement[] {
  const { orderId, providerChargeId, previousRef, provider, method, now } =
    input;
  const manual = input.manual ?? null;
  const insertManual = manual
    ? d1
        .prepare(
          `INSERT INTO shop_payment_transactions
             (id, order_id, kind, provider, method, provider_ref,
              provider_charge_id, reference, status, amount_satang, currency,
              created_by, note, created_at, processed_at, updated_at)
           SELECT ?4, o.id, 'manual', ?10, ?5, NULL, ?2, ?6,
                  'succeeded', ?7, 'THB', ?8, ?9, ?3, ?3, ?3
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
          manual.txId,
          method,
          manual.reference,
          manual.amountSatang,
          manual.createdBy,
          manual.note,
          manual.provider ?? "manual",
        )
    : null;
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
                   -- A hand-recorded payment never turns a gateway
                   -- attempt into the payment: it inserts its own row.
                   AND ?7 = 0
                   AND (?5 IS NULL OR provider = ?5)
                   AND ((?2 <> '' AND (provider_ref = ?2 OR provider_charge_id = ?2))
                        OR provider_ref = ?4)
                 ORDER BY (?2 <> '' AND (provider_ref = ?2 OR provider_charge_id = ?2)) DESC,
                          created_at DESC
                 LIMIT 1)
            AND ${FLIPPED_GUARD}`,
      )
      .bind(
        orderId,
        providerChargeId,
        now,
        previousRef,
        provider,
        method,
        manual ? 1 : 0,
      ),
    insertManual ??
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

// ─── Orders paid without a ledger row ───────────────────────

/**
 * A paid order with no succeeded row. Current code can't produce one:
 * every write that sets `paid_at` writes the succeeded row in the same
 * batch. Code from before 0058 can. Publish applies migrations before
 * the new Worker is live, and a rollback restores the old code but not
 * the schema, so the old markPaid can run against the migrated schema
 * after the 0058 backfill. It sets paid_at and writes no ledger row.
 */
const UNLEDGERED_PAID = `o.paid_at IS NOT NULL AND o.total_satang >= 0
  AND NOT EXISTS (SELECT 1 FROM shop_payment_transactions t
                   WHERE t.order_id = o.id AND t.status = 'succeeded')`;

/**
 * Give each of these orders that was paid without a ledger row its one
 * succeeded row, built from the order's own columns exactly as the 0058
 * backfill does. Any attempt still pending on it is closed. Idempotent:
 * the insert re-checks "no succeeded row" itself, so a concurrent or
 * repeated call adds nothing. A charge id another succeeded/unapplied
 * row already holds is left off, so the unique index can't fail it.
 *
 * Called by the readers below before they read, so the admin order page
 * and the Admin API never show a paid order with no payment. One cheap
 * indexed read when there is nothing to repair; best-effort: a failure
 * is logged and the read goes on.
 *
 * Returns the number of orders repaired.
 */
export async function repairUnledgeredPaidOrders(
  d1: D1Database,
  orderIds: string[],
  now: string = new Date().toISOString(),
): Promise<number> {
  const ids = [...new Set(orderIds)];
  if (ids.length === 0) return 0;
  try {
    const { results } = await d1
      .prepare(
        `SELECT o.id AS id FROM shop_orders o
          WHERE o.id IN (SELECT value FROM json_each(?1))
            AND ${UNLEDGERED_PAID}`,
      )
      .bind(JSON.stringify(ids))
      .all<{ id: string }>();
    const todo = (results ?? []).map((r) => r.id);
    if (todo.length === 0) return 0;
    const provider = `COALESCE(o.provider_name,
        CASE WHEN o.external_source IS NOT NULL THEN 'external' ELSE 'unknown' END)`;
    const statements: D1PreparedStatement[] = [];
    for (const id of todo) {
      statements.push(
        d1
          .prepare(
            `UPDATE shop_payment_transactions
                SET status = 'cancelled', processed_at = ?2, updated_at = ?2
              WHERE order_id = ?1 AND status = 'pending'
                AND EXISTS (SELECT 1 FROM shop_orders o
                             WHERE o.id = ?1 AND ${UNLEDGERED_PAID})`,
          )
          .bind(id, now),
        d1
          .prepare(
            `INSERT INTO shop_payment_transactions
               (id, order_id, kind, provider, method, provider_ref,
                provider_charge_id, reference, status, amount_satang, currency,
                note, created_at, processed_at, updated_at)
             SELECT ?3, o.id,
                    CASE WHEN o.external_source IS NOT NULL AND o.provider_name IS NULL
                      THEN 'external' ELSE 'charge' END,
                    ${provider},
                    NULL,
                    NULLIF(o.provider_charge_id, ''),
                    CASE WHEN EXISTS (
                        SELECT 1 FROM shop_payment_transactions t2
                         WHERE t2.provider = ${provider}
                           AND t2.provider_charge_id = o.provider_charge_id
                           AND t2.status IN ('succeeded', 'unapplied'))
                      THEN NULL ELSE NULLIF(o.provider_charge_id, '') END,
                    CASE WHEN o.external_source IS NOT NULL
                      THEN o.external_source || ':' || COALESCE(o.external_id, '')
                      ELSE o.order_number END,
                    'succeeded', o.total_satang, 'THB',
                    'backfill (paid without a ledger row)',
                    o.paid_at, o.paid_at, ?2
               FROM shop_orders o
              WHERE o.id = ?1 AND ${UNLEDGERED_PAID}`,
          )
          .bind(id, now, `ptx_rp_${nanoid()}`),
      );
    }
    const res = await d1.batch(statements);
    return res.filter(
      (r, i) =>
        i % 2 === 1 &&
        ((r.meta as { changes?: number } | undefined)?.changes ?? 0) > 0,
    ).length;
  } catch (err) {
    console.error(
      "[shop.ledger] repairing paid orders without a ledger row failed:",
      err instanceof Error ? err.message : err,
    );
    return 0;
  }
}

/** Every ledger row of an order, oldest first. */
export async function listOrderPayments(
  d1: D1Database,
  orderId: string,
): Promise<ShopPaymentTransaction[]> {
  await repairUnledgeredPaidOrders(d1, [orderId]);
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

/**
 * Money rows for many orders at once (the admin API serializer):
 * succeeded payments plus unapplied captures (0059) — never pending,
 * failed or superseded attempts.
 */
export async function listMoneyRows(
  d1: D1Database,
  orderIds: string[],
): Promise<ShopPaymentTransaction[]> {
  if (orderIds.length === 0) return [];
  await repairUnledgeredPaidOrders(d1, orderIds);
  return drizzle(d1)
    .select()
    .from(shopPaymentTransactions)
    .where(
      and(
        inArray(shopPaymentTransactions.orderId, orderIds),
        inArray(shopPaymentTransactions.status, ["succeeded", "unapplied"]),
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
  await repairUnledgeredPaidOrders(d1, [orderId]);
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

// ─── Unapplied money (0059) ─────────────────────────────────

/**
 * Record money that arrived but cannot be applied to its order: paid
 * after the order was cancelled, the wrong amount, a second payment on
 * an already-paid order. NEVER moves the order's axes; it only makes the
 * money visible ("refund due") and bumps `updated_at` so ERP syncs see it.
 *
 * Keyed by (provider, capture id) — the 0058 unique index on
 * succeeded/unapplied rows — so a replayed event records nothing new.
 * The attempt row the money landed on (same ref / charge id) becomes the
 * unapplied row; otherwise a new row is inserted. All in one batch.
 *
 * Returns the row id when this call recorded it, null for a replay.
 */
export async function recordUnapplied(
  d1: D1Database,
  input: {
    orderId: string;
    provider: string;
    /** Charge id (or payment-link id when no charge id was reported). */
    captureId: string;
    /**
     * The attempt ref the money was reported on, when it differs from
     * `captureId` (a payment link whose charge id was looked up). That
     * attempt row becomes the unapplied row.
     */
    attemptRef?: string | null;
    amountSatang: number;
    method?: string | null;
    reason: string;
    now?: string;
  },
): Promise<string | null> {
  const { orderId, provider, captureId, reason } = input;
  if (!captureId) throw new Error("recordUnapplied needs a capture id");
  if (!Number.isInteger(input.amountSatang) || input.amountSatang < 0) {
    throw new Error("recordUnapplied needs a non-negative integer amount");
  }
  const now = input.now ?? new Date().toISOString();
  const id = `ptx_${nanoid()}`;
  const notYet = `NOT EXISTS (SELECT 1 FROM shop_payment_transactions
      WHERE provider = ?2 AND provider_charge_id = ?3
        AND status IN ('succeeded', 'unapplied'))`;
  const results = await d1.batch([
    // 1. The attempt the money landed on becomes the unapplied row.
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET status = 'unapplied', provider_charge_id = ?3,
                amount_satang = ?4, method = COALESCE(?6, method),
                note = ?5, processed_at = ?7, updated_at = ?7,
                resolved_at = NULL, resolved_by = NULL, resolution_note = NULL
          WHERE id = (SELECT id FROM shop_payment_transactions
                       WHERE order_id = ?1 AND provider = ?2
                         AND status IN ('pending', 'cancelled', 'failed')
                         AND (provider_ref = ?3 OR provider_charge_id = ?3
                              OR (?8 IS NOT NULL AND provider_ref = ?8))
                       ORDER BY (provider_ref = ?3 OR provider_charge_id = ?3) DESC,
                                created_at DESC
                       LIMIT 1)
            AND ${notYet}`,
      )
      .bind(
        orderId,
        provider,
        captureId,
        input.amountSatang,
        reason,
        input.method ?? null,
        now,
        input.attemptRef || null,
      ),
    // 2. Otherwise a new row.
    d1
      .prepare(
        `INSERT INTO shop_payment_transactions
           (id, order_id, kind, provider, method, provider_ref,
            provider_charge_id, reference, status, amount_satang, currency,
            note, created_at, processed_at, updated_at)
         SELECT ?8, o.id, 'charge', ?2, ?6, ?3, ?3, o.order_number,
                'unapplied', ?4, 'THB', ?5, ?7, ?7, ?7
           FROM shop_orders o
          WHERE o.id = ?1 AND ${notYet}
         ON CONFLICT DO NOTHING`,
      )
      .bind(
        orderId,
        provider,
        captureId,
        input.amountSatang,
        reason,
        input.method ?? null,
        now,
        id,
      ),
    // 3. The order changed for an ERP (contract: updated_at bumps on
    //    every change) — only when this call recorded the row.
    d1
      .prepare(
        `UPDATE shop_orders SET updated_at = ?3
          WHERE id = ?1 AND EXISTS (SELECT 1 FROM shop_payment_transactions
                 WHERE order_id = ?1 AND provider_charge_id = ?2
                   AND status = 'unapplied' AND processed_at = ?3)`,
      )
      .bind(orderId, captureId, now),
  ]);
  // Did THIS call record it? Decided by the statements' own change
  // counts, never by matching timestamps: a replay in the same
  // millisecond would otherwise look like a fresh record.
  const changed = (i: number) =>
    ((results[i]?.meta as { changes?: number } | undefined)?.changes ?? 0) > 0;
  if (!changed(0) && !changed(1)) return null;
  const row = await d1
    .prepare(
      `SELECT id FROM shop_payment_transactions
        WHERE order_id = ?1 AND provider = ?2 AND provider_charge_id = ?3
          AND status = 'unapplied'`,
    )
    .bind(orderId, provider, captureId)
    .first<{ id: string }>();
  return row?.id ?? null;
}

/** Is this capture already in the ledger as money (succeeded / unapplied)? */
export async function hasCapture(
  d1: D1Database,
  input: { orderId: string; provider: string; captureId: string },
): Promise<boolean> {
  if (!input.captureId) return false;
  const row = await d1
    .prepare(
      `SELECT 1 AS hit FROM shop_payment_transactions
        WHERE order_id = ?1 AND provider = ?2
          AND status IN ('succeeded', 'unapplied')
          AND (provider_charge_id = ?3 OR provider_ref = ?3)
        LIMIT 1`,
    )
    .bind(input.orderId, input.provider, input.captureId)
    .first();
  return Boolean(row);
}

/**
 * Which provider took the payment an order was settled with (`ref` is
 * the order's provider_charge_id): the succeeded ledger row holding that
 * ref, else the order's own provider_name (orders paid before the
 * ledger). Null when neither says.
 *
 * A gateway webhook uses this before asking its gateway whether a new
 * capture is "the same payment": a ref another provider owns (a
 * staff-recorded `manual:` payment, an approved slip, COD, the other
 * gateway) can never be the same payment, and the gateway would only
 * 404 it.
 */
export async function settledProvider(
  d1: D1Database,
  input: { orderId: string; ref: string },
): Promise<string | null> {
  if (input.ref) {
    const row = await d1
      .prepare(
        `SELECT provider FROM shop_payment_transactions
          WHERE order_id = ?1 AND status = 'succeeded'
            AND (provider_charge_id = ?2 OR provider_ref = ?2)
          ORDER BY processed_at DESC LIMIT 1`,
      )
      .bind(input.orderId, input.ref)
      .first<{ provider: string }>();
    if (row?.provider) return row.provider;
  }
  const order = await d1
    .prepare(`SELECT provider_name FROM shop_orders WHERE id = ?1`)
    .bind(input.orderId)
    .first<{ provider_name: string | null }>();
  return order?.provider_name ?? null;
}

/**
 * The real charge id behind a settled payment link became known (the
 * order and its succeeded row still hold the link id). Swap it in on
 * both, together — refunds need the charge id. Only on a fully `paid`
 * order still pointing at the link.
 */
export async function adoptCaptureId(
  d1: D1Database,
  input: { orderId: string; fromRef: string; chargeId: string },
): Promise<void> {
  const now = new Date().toISOString();
  await d1.batch([
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET provider_charge_id = ?3, updated_at = ?4
          WHERE order_id = ?1 AND status = 'succeeded'
            AND provider_charge_id = ?2
            AND EXISTS (SELECT 1 FROM shop_orders WHERE id = ?1
                         AND financial_status = 'paid' AND provider_charge_id = ?2)`,
      )
      .bind(input.orderId, input.fromRef, input.chargeId, now),
    d1
      .prepare(
        `UPDATE shop_orders SET provider_charge_id = ?3, updated_at = ?4
          WHERE id = ?1 AND financial_status = 'paid' AND provider_charge_id = ?2`,
      )
      .bind(input.orderId, input.fromRef, input.chargeId, now),
  ]);
}

/** Σ unresolved unapplied money on an order, in satang ("refund due"). */
export async function unappliedSatang(
  d1: D1Database,
  orderId: string,
): Promise<number> {
  const row = await d1
    .prepare(
      `SELECT COALESCE(SUM(amount_satang), 0) AS total
         FROM shop_payment_transactions
        WHERE order_id = ?1 AND status = 'unapplied' AND resolved_at IS NULL`,
    )
    .bind(orderId)
    .first<{ total: number }>();
  return row?.total ?? 0;
}

/** Pure: does this order owe the customer money back? */
export function isRefundDue(unappliedOpenSatang: number): boolean {
  return unappliedOpenSatang > 0;
}

/**
 * Mark an unapplied row resolved (refunded in the gateway dashboard,
 * settled with the customer, …). Idempotent: an already-resolved row is
 * left as is. Returns true when this call resolved it.
 */
export async function resolveUnapplied(
  d1: D1Database,
  input: {
    orderId: string;
    txId?: string;
    /** Resolve by capture id instead (a matching gateway refund). */
    captureId?: string;
    provider?: string;
    by: string;
    note: string;
  },
): Promise<boolean> {
  const now = new Date().toISOString();
  const [res] = await d1.batch([
    d1
      .prepare(
        `UPDATE shop_payment_transactions
            SET resolved_at = ?4, resolved_by = ?5, resolution_note = ?6,
                updated_at = ?4
          WHERE order_id = ?1 AND status = 'unapplied' AND resolved_at IS NULL
            AND ((?2 IS NOT NULL AND id = ?2)
                 OR (?3 IS NOT NULL AND provider_charge_id = ?3
                     AND (?7 IS NULL OR provider = ?7)))`,
      )
      .bind(
        input.orderId,
        input.txId ?? null,
        input.captureId ?? null,
        now,
        input.by,
        input.note.slice(0, 500),
        input.provider ?? null,
      ),
    d1
      .prepare(
        `UPDATE shop_orders SET updated_at = ?2
          WHERE id = ?1 AND EXISTS (SELECT 1 FROM shop_payment_transactions
                 WHERE order_id = ?1 AND resolved_at = ?2)`,
      )
      .bind(input.orderId, now),
  ]);
  return ((res?.meta as { changes?: number } | undefined)?.changes ?? 0) > 0;
}
