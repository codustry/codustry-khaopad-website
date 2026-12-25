/**
 * Follow-ups for cross-channel single-use codes (promotions contract §7):
 * commit a central reservation when its order is paid, release it when
 * the order is cancelled or expires. Queued as connector sync jobs (kind
 * CENTRAL_JOB) so they retry with the job runner's backoff and land in
 * the connector's activity view; the handler lives with the connector
 * (`$lib/server/connectors/tonbab-central.ts`).
 *
 * Plain SQL against sync_jobs (same row shape as connectors/jobs.ts
 * `enqueueJob`), so the shop plugin does not import the connector layer.
 */
import { nanoid } from "nanoid";

export const CENTRAL_JOB = "promotions.central";

export type CentralFollowUp = {
  connectorId: string;
  action: "commit" | "release";
  discountId: string;
  orderId: string;
  code: string;
  reservationId: string;
  amountSatang: number;
  reason?: "cancelled" | "expired" | "aborted";
};

/** Queue one follow-up; a duplicate of a queued or running one is a no-op. */
export async function queueCentralFollowUp(
  d1: D1Database,
  f: CentralFollowUp,
  now: Date = new Date(),
): Promise<void> {
  const iso = now.toISOString();
  await d1
    .prepare(
      `INSERT INTO sync_jobs (id, connector_id, kind, payload, status, attempts,
         next_attempt_at, dedupe_key, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, 'queued', 0, ?5, ?6, ?5, ?5)
       ON CONFLICT DO NOTHING`,
    )
    .bind(
      `job_${nanoid(12)}`,
      f.connectorId,
      CENTRAL_JOB,
      JSON.stringify({
        action: f.action,
        discount_id: f.discountId,
        order_id: f.orderId,
        code: f.code,
        reservation_id: f.reservationId,
        amount_satang: f.amountSatang,
        ...(f.reason ? { reason: f.reason } : {}),
      }),
      iso,
      `central:${f.action}:${f.orderId}:${f.discountId}`,
    )
    .run();
}

/**
 * Run at payment for the order (`orderId`), and by the shop sweep as the
 * safety net: a paid order's redemption still
 * marked `reserved` centrally gets its commit queued (again; the dedupe
 * key and Tonbab's idempotency make a repeat harmless).
 */
export async function sweepCentralCommits(
  d1: D1Database,
  opts: { limit?: number; orderId?: string } = {},
): Promise<number> {
  const rows = await d1
    .prepare(
      `SELECT r.discount_id, r.order_id, r.amount_satang, r.central_reservation_id,
              r.central_connector_id, COALESCE(rc.code, d.code) AS code
       FROM shop_discount_redemptions r
       LEFT JOIN shop_discount_redeem_codes rc ON rc.id = r.redeem_code_id
       LEFT JOIN shop_discount_codes d ON d.id = r.discount_id
       WHERE r.status = 'redeemed' AND r.central_status = 'reserved'
         AND r.central_reservation_id IS NOT NULL
         AND r.central_connector_id IS NOT NULL
         AND (?2 IS NULL OR r.order_id = ?2)
       LIMIT ?1`,
    )
    .bind(opts.limit ?? 50, opts.orderId ?? null)
    .all<{
      discount_id: string;
      order_id: string;
      amount_satang: number;
      central_reservation_id: string;
      central_connector_id: string;
      code: string;
    }>();
  const list = rows.results ?? [];
  for (const r of list) {
    await queueCentralFollowUp(d1, {
      connectorId: r.central_connector_id,
      action: "commit",
      discountId: r.discount_id,
      orderId: r.order_id,
      code: r.code,
      reservationId: r.central_reservation_id,
      amountSatang: r.amount_satang,
    });
  }
  return list.length;
}
