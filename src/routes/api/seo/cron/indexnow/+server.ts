/**
 * GET/POST /api/seo/cron/indexnow — IndexNow sweep.
 *
 * Submits every live article, page, product and collection (the last two
 * only while the shop plugin is on) changed since
 * the previous run to IndexNow (see $lib/server/seo/indexnow.ts). Called
 * by an external scheduler like the other cron endpoints; every 10–60
 * minutes is plenty. Does nothing until INDEXNOW_KEY is set.
 *
 * Auth: CRON_SECRET in the `X-Cron-Secret` header (docs/DEPLOYMENT.md).
 *
 * Returns: { submitted, status, since, skipped? }
 */
import { error, json } from "@sveltejs/kit";
import { resolveOrigin } from "$lib/seo";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import { hasCronSecret } from "$lib/server/http/cron-secret";
import { runIndexNowSweep } from "$lib/server/seo/indexnow";
import { isShopEnabled } from "$lib/server/plugins/enabled";
import type { RequestHandler } from "./$types";

const run: RequestHandler = async ({ request, platform, url, locals }) => {
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  if (!hasCronSecret(request, env, "seo.indexnow")) {
    throw error(401, "Invalid or missing token");
  }
  const result = await runIndexNowSweep({
    d1: env.DB,
    origin: resolveOrigin(url, env.PUBLIC_SITE_URL),
    key: env.INDEXNOW_KEY,
    locales: SUPPORTED_LOCALES,
    shop: await isShopEnabled(locals),
  });
  return json(result, { headers: { "Cache-Control": "no-store" } });
};

export const GET = run;
export const POST = run;
