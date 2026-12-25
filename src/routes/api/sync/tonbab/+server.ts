/**
 * POST /api/sync/tonbab — inbound Tonbab POS push (#160 Phase E-1).
 *
 * Auth is the BEAM MODEL, not API-key auth: Tonbab signs the RAW body
 * with HMAC-SHA256. Preferred, keyed with TONBAB_INBOUND_SECRET: `Tonbab-Signature: t=<unix>,v1=<hex>` over "<t>.<body>"
 * (5-minute window, replay-resistant). Legacy, still accepted during the
 * transition and only while TONBAB_WEBHOOK_SECRET is stored: base64
 * digest of the body alone in `X-Tonbab-Signature`.
 * See verifyTonbabRequest. We verify in constant time before touching
 * the payload.
 *
 * Responses:
 *   503 — no platform / neither TONBAB_INBOUND_SECRET nor
 *         TONBAB_WEBHOOK_SECRET configured (pairing
 *         incomplete; retrying without operator action cannot help,
 *         but 503 signals "temporarily not ready" honestly)
 *   401 — missing, malformed, stale or invalid signature
 *   400 — signed but unparseable/malformed envelope
 *   413 — batch exceeds MAX_ORDERS_PER_BATCH / MAX_ITEMS_PER_ORDER
 *         (`BATCH_TOO_LARGE`; split and resend)
 *   200 — batch processed; per-order results in the body (individual
 *         order failures are results entries, never a batch failure —
 *         Tonbab retries only the failed items)
 *
 * Echo-loop guard: POS-originated creations never emit order.created
 * (createExternalOrder skips it); transitions DO emit through the
 * normal dispatcher with `channel` in every payload so Tonbab can
 * self-filter its own orders. See docs/tonbab-sync.md.
 */
import { background } from "$lib/server/background";
import { json } from "@sveltejs/kit";
import { getSecret } from "$lib/server/secrets/service";
import {
  parseTonbabSyncBody,
  processTonbabSync,
  verifyTonbabRequest,
} from "$lib/server/sync/tonbab";
import { OrderService } from "$plugins/shop/order-service";
import { dispatchEvent } from "$lib/server/webhooks";
import {
  getActiveConnectorByKind,
  patchConnector,
} from "$lib/server/connectors/service";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = async ({ request, platform, locals }) => {
  const env = platform?.env;
  if (!env?.DB) {
    return json({ ok: false, code: "NO_PLATFORM" }, { status: 503 });
  }

  const inbound = await getSecret(env, "TONBAB_INBOUND_SECRET");
  const legacy = await getSecret(env, "TONBAB_WEBHOOK_SECRET");
  if (!inbound && !legacy) {
    return json({ ok: false, code: "SYNC_NOT_CONFIGURED" }, { status: 503 });
  }

  const rawBody = await request.text();
  const verified = await verifyTonbabRequest(
    { inbound, legacy },
    rawBody,
    request.headers,
  );
  if (!verified.ok) {
    // eslint-disable-next-line no-console
    console.warn(`[sync.tonbab] verify failed: ${verified.code}`);
    return json({ ok: false, code: verified.code }, { status: 401 });
  }

  const parsed = parseTonbabSyncBody(rawBody);
  if (!parsed.ok) {
    // 413 for size, 400 for shape. The batch is rejected WHOLE — a
    // batch big enough to exhaust the Workers CPU/subrequest budget
    // would otherwise die mid-loop and leave a committed prefix,
    // which an at-least-once sender cannot reason about.
    return json(
      { ok: false, code: parsed.code, message: parsed.message },
      { status: parsed.code === "BATCH_TOO_LARGE" ? 413 : 400 },
    );
  }

  // Transitions emit domain events through the core dispatcher —
  // fire-and-forget, same wiring as the Beam webhook. Every payload
  // carries `channel`, which is Tonbab's self-filter key.
  // When the Tonbab connector is paired, events caused by this push
  // carry its id as `origin_connector`, so they are never sent back to
  // Tonbab (no echo).
  const connector = await getActiveConnectorByKind(env.DB, "tonbab").catch(
    () => null,
  );
  const orderSvc = new OrderService(env.DB, {
    emitEvent: (event, payload) =>
      background(
        platform,
        dispatchEvent(locals.content, {
          event,
          payload: connector
            ? { ...payload, origin_connector: connector.id }
            : payload,
        }),
      ),
  });

  const results = await processTonbabSync(env.DB, orderSvc, parsed.body);
  if (connector) {
    await patchConnector(env.DB, connector.id, {
      lastInboundAt: new Date().toISOString(),
    }).catch(() => {});
  }
  return json({ ok: true, results });
};
