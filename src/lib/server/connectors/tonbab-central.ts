/**
 * Cross-channel single-use codes (promotions contract §7), the Khao Pad
 * side: the `centralReserve` hook checkout/start hands to createFromCart,
 * and the sync-job handler that commits or releases a reservation.
 *
 * A `redemption_scope: "global"` code counts once across every channel,
 * so it is only good when Tonbab says so. Tonbab unreachable (timeout,
 * network, 5xx, or no promotions API configured) refuses the code: fail
 * closed. Codes scoped to this channel never come here and keep working
 * when Tonbab is down.
 */
import type { ContentProvider } from "$lib/server/content/types";
import { normalizePhone } from "$lib/shop/phone";
import {
  CentralReserveError,
  type CentralClaim,
} from "$plugins/shop/order-service";
import {
  PENDING_ORDER_EXPIRY_MS,
  pendingOrderExpiryMs,
} from "$plugins/shop/order-service";
import { CENTRAL_JOB } from "$plugins/shop/central-jobs";
import { JobError, type ConnectorContext, type JobResult } from "./manifest";
import { getActiveConnectorByKind } from "./service";
import {
  centralConfig,
  commitCentral,
  releaseCentral,
  reserveCentral,
  type CentralConfig,
} from "./tonbab-promotions";

export { CENTRAL_JOB };

type Fetch = typeof fetch;

async function setCentral(
  d1: D1Database,
  discountId: string,
  orderId: string,
  fields: {
    status: "reserved" | "committed" | "released" | "conflict" | null;
    reservationId?: string | null;
    connectorId?: string | null;
  },
): Promise<void> {
  const sets = ["central_status = ?3"];
  const args: unknown[] = [discountId, orderId, fields.status];
  if (fields.reservationId !== undefined) {
    args.push(fields.reservationId);
    sets.push(`central_reservation_id = ?${args.length}`);
  }
  if (fields.connectorId !== undefined) {
    args.push(fields.connectorId);
    sets.push(`central_connector_id = ?${args.length}`);
  }
  await d1
    .prepare(
      `UPDATE shop_discount_redemptions SET ${sets.join(", ")}
       WHERE discount_id = ?1 AND order_id = ?2`,
    )
    .bind(...args)
    .run();
  // The redemption feed reports central_status to the connector.
  await d1
    .prepare(
      `UPDATE shop_discount_redemption_feed SET central_status = ?3, updated_at = ?4
       WHERE discount_id = ?1 AND order_id = ?2`,
    )
    .bind(discountId, orderId, fields.status, new Date().toISOString())
    .run();
}

/**
 * The hook for createFromCart. Reserves every claim with Tonbab; on the
 * first failure it releases the ones already taken (best-effort, so a
 * lost release only waits for Tonbab's TTL) and throws
 * CentralReserveError.
 */
export function tonbabCentralReserver(
  deps: {
    env: App.Platform["env"];
    content: Pick<ContentProvider, "getWebhook">;
  },
  opts: { fetchImpl?: Fetch } = {},
) {
  return async (input: {
    orderId: string;
    email: string;
    phone: string | null;
    claims: CentralClaim[];
  }): Promise<void> => {
    const d1 = deps.env.DB;
    const connector = await getActiveConnectorByKind(d1, "tonbab");
    const cfg: CentralConfig | null = connector
      ? await centralConfig(deps.env, deps.content, connector)
      : null;
    if (!cfg) {
      throw new CentralReserveError(
        "unreachable",
        input.claims[0].code,
        "Tonbab promotions API not configured",
      );
    }
    const taken: Array<{ claim: CentralClaim; reservationId: string }> = [];
    for (const claim of input.claims) {
      const r = await reserveCentral(
        cfg,
        {
          orderId: input.orderId,
          code: claim.code,
          // Contract: lower-case email, E.164 phone.
          customer: {
            email: input.email ? input.email.trim().toLowerCase() : null,
            phone: normalizePhone(input.phone) ?? null,
          },
          amountSatang: claim.amountSatang,
          ttlSeconds: Math.round(
            (pendingOrderExpiryMs(deps.env.SHOP_PENDING_ORDER_EXPIRY_HOURS) ||
              PENDING_ORDER_EXPIRY_MS) / 1000,
          ),
        },
        opts.fetchImpl,
      );
      if (r.ok) {
        await setCentral(d1, claim.discountId, input.orderId, {
          status: "reserved",
          reservationId: r.reservationId,
          connectorId: cfg.connectorId,
        });
        taken.push({ claim, reservationId: r.reservationId });
        continue;
      }
      for (const t of taken) {
        await releaseCentral(
          cfg,
          {
            reservationId: t.reservationId,
            orderId: input.orderId,
            code: t.claim.code,
            reason: "aborted",
          },
          opts.fetchImpl,
        ).catch(() => null);
        // Released already: keep releaseRedemption from queueing it again.
        await setCentral(d1, t.claim.discountId, input.orderId, {
          status: null,
          reservationId: null,
          connectorId: null,
        });
      }
      throw new CentralReserveError(
        r.reason === "unreachable"
          ? "unreachable"
          : r.reason === "code_used"
            ? "code_used"
            : "rejected",
        claim.code,
        r.detail,
      );
    }
  };
}

/** Sync-job handler: commit or release one central reservation. */
export async function runCentralJob(
  ctx: ConnectorContext,
  payload: Record<string, unknown>,
  opts: { fetchImpl?: Fetch } = {},
): Promise<JobResult> {
  const action = payload.action === "release" ? "release" : "commit";
  const discountId = String(payload.discount_id ?? "");
  const orderId = String(payload.order_id ?? "");
  const code = String(payload.code ?? "");
  const reservationId = String(payload.reservation_id ?? "");
  if (!discountId || !orderId || !code || !reservationId) {
    throw new JobError("Malformed central follow-up payload.", false);
  }
  const cfg = await centralConfig(ctx.env, ctx.content, ctx.connector);
  if (!cfg) {
    // Retry: an admin may restore the token; the job dead-letters otherwise.
    throw new JobError("Tonbab promotions API not configured.", true);
  }
  const outcome =
    action === "commit"
      ? await commitCentral(
          cfg,
          {
            reservationId,
            orderId,
            code,
            amountSatang: Number(payload.amount_satang ?? 0),
          },
          opts.fetchImpl,
        )
      : await releaseCentral(
          cfg,
          {
            reservationId,
            orderId,
            code,
            reason: String(payload.reason ?? "cancelled"),
          },
          opts.fetchImpl,
        );
  if (outcome.done) {
    await setCentral(ctx.db, discountId, orderId, {
      status: action === "commit" ? "committed" : "released",
    });
    await ctx.log({
      direction: "outbound",
      action: `promotions.${action}`,
      result: "applied",
      externalId: reservationId,
      detail: outcome.detail,
    });
    return { summary: { action, order_id: orderId, result: outcome.detail } };
  }
  if (outcome.retryable) throw new JobError(outcome.detail, true);
  // Refused for good: a person has to look (central_status: conflict).
  await setCentral(ctx.db, discountId, orderId, { status: "conflict" });
  await ctx.log({
    direction: "outbound",
    action: `promotions.${action}`,
    result: "error",
    externalId: reservationId,
    detail: outcome.detail,
  });
  return {
    summary: {
      action,
      order_id: orderId,
      result: "conflict",
      detail: outcome.detail,
    },
  };
}
