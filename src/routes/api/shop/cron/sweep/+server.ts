import { dbErrorMessage } from "$lib/db-error";
/**
 * GET/POST /api/shop/cron/sweep — reservation + abandoned-cart sweep.
 *
 * Called by an external scheduler (a separate cron Worker, a GitHub
 * Actions `schedule:` workflow, an uptime monitor…). The Worker built
 * by adapter-cloudflare has no `scheduled` handler, so a `[triggers]`
 * block in wrangler.toml alone does not call this. Optional since #154:
 * checkout runs an opportunistic sweep anyway.
 *
 * Auth: shared secret in the `X-Cron-Secret` header (`?token=` is still
 * accepted but logged as a warning, since query strings end up in logs).
 * CRON_SECRET is a secret: set it with
 * `wrangler secret put CRON_SECRET --env <env>`, never in [vars].
 *
 * v4.6.0 (#218): first, pending Beam orders from the last few hours are
 * checked against Beam directly and settled if paid — the safety net for
 * a payment whose webhook never arrived while nobody kept a page open.
 *
 * Returns: { reconciled, releasedReservations, abandonedCarts,
 *            expiredOrders, recoveryEmailsSent, ms }
 */
import { error, json } from "@sveltejs/kit";
import { CartService } from "$plugins/shop/cart-service";
import { sweepCentralCommits } from "$plugins/shop/central-jobs";
import { flushConversions } from "$lib/server/marketing/conversions";
import {
  OrderService,
  pendingOrderExpiryMs,
} from "$plugins/shop/order-service";
import { reconcilePendingBeamOrders } from "$plugins/shop/beam-reconcile.server";
import type { SettleContext } from "$plugins/shop/beam-settle.server";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

async function runSweep(ctx: SettleContext) {
  const { env } = ctx;
  const startedAt = Date.now();
  const svc = new CartService(env.DB);
  const now = new Date();
  // Before anything is released: an order Beam says is paid must be
  // settled, not left pending while its reservation lapses.
  let reconciled = { checked: 0, settled: 0 };
  try {
    reconciled = await reconcilePendingBeamOrders(ctx, now);
  } catch (err) {
    console.warn(
      "[shop.cron] reconcile pass failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }
  // Server-side conversions that are due (retries, missed flushes).
  const conversions = await flushConversions(env, { limit: 50, now });
  const releasedReservations = await svc.sweepExpiredReservations(now);
  const abandonedCarts = await svc.sweepAbandonedCarts(now);
  // Unpaid orders with no activity past the expiry window are cancelled
  // (SHOP_PENDING_ORDER_EXPIRY_HOURS, default 48; "0" disables). Runs
  // after reconcile, so an order Beam reports paid is settled first.
  let expiredOrders = 0;
  try {
    expiredOrders = await new OrderService(env.DB).expireStalePendingOrders(
      now,
      { windowMs: pendingOrderExpiryMs(env.SHOP_PENDING_ORDER_EXPIRY_HOURS) },
    );
  } catch (err) {
    console.warn(
      "[shop.cron] pending-order expiry failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }

  // Promotions §7: queue the Tonbab commit of any paid order's
  // cross-channel code still held centrally (safety net for markPaid).
  let centralCommits = 0;
  try {
    centralCommits = await sweepCentralCommits(env.DB);
  } catch (err) {
    console.warn(
      "[shop.cron] central commit sweep failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }

  // v3.5 recovery emails. Fire-and-forget per cart — one Resend
  // request per eligible cart, mark sent so the next tick skips.
  // Capped by listCartsForRecoveryEmail (50/tick) so a cold-start
  // catch-up doesn't burst Resend.
  // Opt-in (SHOP_ABANDONED_CART_EMAILS=on) — see abandoned-cart-email.ts.
  let recoveryEmailsSent = 0;
  try {
    const { abandonedCartEmailsEnabled, sendAbandonedCartEmail } =
      await import("$plugins/shop/abandoned-cart-email");
    const eligible = abandonedCartEmailsEnabled(env)
      ? await svc.listCartsForRecoveryEmail(now)
      : [];
    for (const cart of eligible) {
      // Mark before sending. If the send fails we've burned this cart's
      // one recovery attempt, which is the cheaper failure: marking
      // after would re-send every minute to everyone whose delivery
      // ambiguously failed (Resend accepted, connection dropped).
      await svc.markRecoveryEmailSent(cart.cartId, now);
      const ok = await sendAbandonedCartEmail(env, cart);
      if (ok) recoveryEmailsSent++;
    }
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[shop.cron] recovery email pass failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }

  // Housekeeping: stale rate-limit counters, back-in-stock signups that
  // were never confirmed, and payment events past their retention.
  try {
    const { pruneRateLimits } = await import("$lib/server/shop/rate-limit");
    const { pruneUnconfirmedBackInStock } =
      await import("$plugins/shop/back-in-stock");
    await pruneRateLimits(env.DB, now.getTime());
    await pruneUnconfirmedBackInStock(env.DB, now);
    // 0059: gateway event log retention (180 days).
    const { prunePaymentEvents } = await import("$plugins/shop/payment-events");
    await prunePaymentEvents(env.DB, now);
    // 0060: transfer-slip images past their retention period (PDPA).
    const { pruneSlipImages } =
      await import("$plugins/shop/slip-service.server");
    await pruneSlipImages(env, now);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[shop.cron] prune pass failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }

  // #154: record the sweep time so checkout-start's opportunistic
  // sweep (throttled on the same key) skips its next window — installs
  // WITH cron enabled shouldn't double-sweep on every checkout.
  try {
    await env.CONTENT_CACHE.put("shop:lastSweepAt", now.toISOString());
  } catch {
    /* bookkeeping only — an extra opportunistic sweep is harmless */
  }

  const ms = Date.now() - startedAt;
  return {
    reconciled,
    releasedReservations,
    conversions,
    abandonedCarts,
    expiredOrders,
    centralCommits,
    recoveryEmailsSent,
    ms,
  };
}

function guard(request: Request, env: App.Platform["env"]) {
  // Prefer header (avoids logging the secret in query strings). Falls
  // back to ?token= for compatibility with Cloudflare Cron Triggers'
  // simplest URL-only form — but log a warning when that path is used.
  const header = request.headers.get("x-cron-secret") ?? "";
  const url = new URL(request.url);
  const token = header || url.searchParams.get("token") || "";
  if (header === "" && url.searchParams.get("token")) {
    // eslint-disable-next-line no-console
    console.warn(
      "[shop.cron] secret received via query string — prefer X-Cron-Secret header (query values are logged)",
    );
  }
  const expected = env.CRON_SECRET ?? "";
  if (!expected || token.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < token.length; i++) {
    diff |= token.charCodeAt(i) ^ expected.charCodeAt(i);
  }
  return diff === 0;
}

export const POST: RequestHandler = async ({
  request,
  platform,
  url,
  locals,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  if (!guard(request, env)) throw error(401, "Invalid or missing token");
  const result = await runSweep({
    env,
    content: locals.content,
    url,
    request,
    platform,
  });
  return json({ ok: true, ...result });
};

// GET for manual triggering in dev + for wrangler-emitted cron requests
// that default to GET.
export const GET: RequestHandler = async ({
  request,
  platform,
  url,
  locals,
}) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  if (!guard(request, env)) throw error(401, "Invalid or missing token");
  const result = await runSweep({
    env,
    content: locals.content,
    url,
    request,
    platform,
  });
  return json({ ok: true, ...result });
};
