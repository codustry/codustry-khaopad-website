import { dbErrorMessage } from "$lib/db-error";
/**
 * GET/POST /api/webhooks/cron/retry — webhook retry sweep (#113).
 *
 * Retries pending webhook deliveries whose next attempt is due (backoff
 * schedule in $lib/server/webhooks/policy.ts) and prunes finished
 * delivery rows older than the retention window.
 *
 * Called by an external scheduler, like /api/shop/cron/sweep: the Worker
 * built by adapter-cloudflare has no `scheduled` handler. Every minute
 * or every few minutes is right; retries are never earlier than their
 * schedule, only later by up to one interval. Without a scheduler,
 * retries still run a few at a time whenever a new event is dispatched.
 *
 * Auth: CRON_SECRET in the `X-Cron-Secret` header (see docs/DEPLOYMENT.md).
 *
 * It also drains the connector sync-job queue (connectors phase 1):
 * due jobs run on the same retry schedule as webhook deliveries.
 *
 * Returns: { due, attempted, succeeded, retrying, failed, dead, pruned,
 *            jobs: { claimed, succeeded, retrying, failed, dead, pruned }, ms }
 */
import { error, json } from "@sveltejs/kit";
import { hasCronSecret } from "$lib/server/http/cron-secret";
import { retryDueDeliveries } from "$lib/server/webhooks";
import { drainSyncJobs, type DrainResult } from "$lib/server/connectors";
import type { RequestHandler } from "./$types";

/** Deliveries attempted per call; the rest wait for the next tick. */
const BATCH = 25;
/** Finished deliveries (succeeded / failed / dead) are kept this long. */
const RETENTION_DAYS = 30;
/** Rows deleted per call at most. */
const PRUNE_LIMIT = 500;

async function run(
  request: Request,
  platform: App.Platform | undefined,
  locals: App.Locals,
) {
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  if (!hasCronSecret(request, env, "webhooks.cron")) {
    throw error(401, "Invalid or missing token");
  }
  const startedAt = Date.now();
  const result = await retryDueDeliveries(locals.content, { limit: BATCH });
  let pruned = 0;
  try {
    pruned = await locals.content.pruneWebhookDeliveries(
      new Date(startedAt - RETENTION_DAYS * 86_400_000).toISOString(),
      PRUNE_LIMIT,
    );
  } catch (err) {
    console.warn(
      "[webhooks.cron] prune failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  }
  let jobs: DrainResult | { error: string };
  try {
    jobs = await drainSyncJobs({ env, content: locals.content });
  } catch (err) {
    // A connector failure must never stop webhook retries.
    const message = err instanceof Error ? dbErrorMessage(err) : String(err);
    console.warn("[webhooks.cron] sync jobs failed:", message);
    jobs = { error: message };
  }
  return json({
    ok: true,
    ...result,
    pruned,
    jobs,
    ms: Date.now() - startedAt,
  });
}

export const POST: RequestHandler = ({ request, platform, locals }) =>
  run(request, platform, locals);

export const GET: RequestHandler = ({ request, platform, locals }) =>
  run(request, platform, locals);
