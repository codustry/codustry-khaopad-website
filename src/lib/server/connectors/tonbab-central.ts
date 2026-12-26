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
import {
  CENTRAL_JOB,
  cancelReleaseRef,
  queueCentralFollowUp,
} from "$plugins/shop/central-jobs";
import { COD_HOLD_MS, COD_PROVIDER } from "$plugins/shop/cod";
import { JobError, type ConnectorContext, type JobResult } from "./manifest";
import { getActiveConnectorByKind } from "./service";
import {
  centralConfig,
  commitCentral,
  releaseByRef,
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

/** After a reserve timeout, wait this long before releasing by order_ref. */
export const RELEASE_REF_DELAY_MS = 10 * 60 * 1000;

/**
 * Reservation TTL. An online order is unpaid for at most the pending
 * window; a COD order stays pending until the cash is collected (up to
 * COD_HOLD_DAYS) and only commits then, so its hold lasts that long plus
 * a day.
 */
export function reserveTtlSeconds(
  env: Pick<App.Platform["env"], "SHOP_PENDING_ORDER_EXPIRY_HOURS">,
  providerName: string,
): number {
  if (providerName === COD_PROVIDER)
    return Math.round((COD_HOLD_MS + 24 * 60 * 60 * 1000) / 1000);
  return Math.round(
    (pendingOrderExpiryMs(env.SHOP_PENDING_ORDER_EXPIRY_HOURS) ||
      PENDING_ORDER_EXPIRY_MS) / 1000,
  );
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
    cartId: string;
    providerName: string;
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
          ttlSeconds: reserveTtlSeconds(deps.env, input.providerName),
          cartId: input.cartId,
        },
        opts.fetchImpl,
      );
      if (r.ok) {
        await cancelReleaseRef(d1, input.cartId, claim.code).catch(() => {});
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
      if (r.reason === "unreachable" && r.maybeHeld) {
        // The request may have reached Tonbab: release what this order may
        // hold, later (a resubmit within the delay replays the same
        // reservation and cancels this job).
        await queueCentralFollowUp(
          d1,
          {
            connectorId: cfg.connectorId,
            action: "release_ref",
            discountId: claim.discountId,
            orderId: input.orderId,
            code: claim.code,
            reservationId: "",
            amountSatang: claim.amountSatang,
            reason: "aborted",
            cartId: input.cartId,
          },
          new Date(),
          { delayMs: RELEASE_REF_DELAY_MS },
        ).catch(() => {});
      }
      throw new CentralReserveError(r.reason, claim.code, r.detail);
    }
  };
}

async function orderTimeline(
  d1: D1Database,
  orderId: string,
  message: string,
): Promise<void> {
  await d1
    .prepare(
      `INSERT INTO shop_order_events (id, order_id, kind, message, actor_email, created_at)
       SELECT ?1, id, 'sync', ?3, NULL, ?4 FROM shop_orders WHERE id = ?2`,
    )
    .bind(
      `oev_${crypto.randomUUID()}`,
      orderId,
      message,
      new Date().toISOString(),
    )
    .run()
    .catch(() => {});
}

/** Sync-job handler: commit or release one central reservation. */
export async function runCentralJob(
  ctx: ConnectorContext,
  payload: Record<string, unknown>,
  opts: { fetchImpl?: Fetch } = {},
): Promise<JobResult> {
  const action =
    payload.action === "release"
      ? "release"
      : payload.action === "release_ref"
        ? "release_ref"
        : "commit";
  const discountId = String(payload.discount_id ?? "");
  const orderId = String(payload.order_id ?? "");
  const code = String(payload.code ?? "");
  const reservationId = String(payload.reservation_id ?? "");
  const cartId = String(payload.cart_id ?? "");
  if (
    !discountId ||
    !orderId ||
    !code ||
    (action === "release_ref" ? !cartId : !reservationId)
  ) {
    throw new JobError("Malformed central follow-up payload.", false);
  }
  const cfg = await centralConfig(ctx.env, ctx.content, ctx.connector);
  if (!cfg) {
    // Retry: an admin may restore the token; the job dead-letters otherwise.
    throw new JobError("Tonbab promotions API not configured.", true);
  }
  const outcome =
    action === "release_ref"
      ? await releaseByRef(cfg, { orderId, cartId, code }, opts.fetchImpl)
      : action === "commit"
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
    // release_ref: the order was never written; no redemption row.
    if (action !== "release_ref")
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
  // Refused for good: a person has to look (central_status: conflict,
  // on the order's timeline and in the connector's activity).
  if (action !== "release_ref") {
    await setCentral(ctx.db, discountId, orderId, { status: "conflict" });
    await orderTimeline(
      ctx.db,
      orderId,
      action === "commit"
        ? `Tonbab did not count code ${code} (${outcome.detail}). Check the code's use in Tonbab.`
        : `Tonbab did not release code ${code} (${outcome.detail}).`,
    );
  }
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
