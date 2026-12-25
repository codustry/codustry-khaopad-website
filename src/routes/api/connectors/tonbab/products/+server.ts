/**
 * POST /api/connectors/tonbab/products: Tonbab pushes product snapshots
 * (contracts/connectors/product-sync.md §3).
 *
 * Auth is the POS-push model: `Tonbab-Signature` v2 (t=, v1= hex HMAC of
 * "<t>.<raw body>") keyed with the pairing's inbound secret, 300 s
 * window, verified in constant time before the body is parsed. The
 * legacy un-timestamped header is not accepted here.
 *
 * Responses: 503 not configured · 401 bad signature · 403 product sync
 * off · 400 malformed · 413 more than 100 items · 200 per-item results.
 * Only the fields Tonbab owns are ever applied (ownership.ts).
 */
import { json } from "@sveltejs/kit";
import { background } from "$lib/server/background";
import { getSecret } from "$lib/server/secrets/service";
import { verifyTonbabRequest } from "$lib/server/sync/tonbab";
import {
  drainSyncJobs,
  getActiveConnectorByKind,
  patchConnector,
} from "$lib/server/connectors";
import {
  parseProductSyncEnvelope,
  PRODUCT_SYNC_API_VERSION,
} from "$lib/server/connectors/product-sync/contract";
import {
  processProductPush,
  productSyncEnabled,
} from "$lib/server/connectors/product-sync/engine";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, platform, locals }) => {
  const env = platform?.env;
  if (!env?.DB) {
    return json({ ok: false, code: "NO_PLATFORM" }, { status: 503 });
  }
  const inbound = await getSecret(env, "TONBAB_INBOUND_SECRET");
  if (!inbound) {
    return json({ ok: false, code: "SYNC_NOT_CONFIGURED" }, { status: 503 });
  }
  const rawBody = await request.text();
  // v2 only: pass no legacy secret, so the old header is refused.
  const verified = await verifyTonbabRequest(
    { inbound },
    rawBody,
    request.headers,
  );
  if (!verified.ok) {
    return json({ ok: false, code: verified.code }, { status: 401 });
  }

  const connector = await getActiveConnectorByKind(env.DB, "tonbab").catch(
    () => null,
  );
  if (!connector || !productSyncEnabled(connector)) {
    return json(
      {
        ok: false,
        code: "PRODUCT_SYNC_DISABLED",
        message:
          "Turn on product sync for Tonbab in Khao Pad (Settings → Apps & channels).",
      },
      { status: 403 },
    );
  }

  const parsed = parseProductSyncEnvelope(rawBody);
  if (!parsed.ok) {
    return json(
      { ok: false, code: parsed.code, message: parsed.message },
      { status: parsed.code === "BATCH_TOO_LARGE" ? 413 : 400 },
    );
  }

  const deps = {
    env,
    content: locals.content,
    background: (p: Promise<unknown>) => background(platform, p),
  };
  const { results, queuedJobs } = await processProductPush(
    deps,
    connector,
    parsed.body.items,
  );
  await patchConnector(env.DB, connector.id, {
    lastInboundAt: new Date().toISOString(),
  }).catch(() => {});
  // Create drafts and copy images now rather than at the next cron tick,
  // so a "Publish to website" in Tonbab shows up within about a minute.
  if (queuedJobs.length) {
    background(
      platform,
      drainSyncJobs(
        { env, content: locals.content },
        { limit: 5, budgetMs: 20_000 },
      ),
    );
  }
  return json({ ok: true, api_version: PRODUCT_SYNC_API_VERSION, results });
};
