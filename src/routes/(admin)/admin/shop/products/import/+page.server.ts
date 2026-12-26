/**
 * Products → Import from Tonbab: source products Tonbab sells online that
 * are not on the site yet (contracts/connectors/product-sync.md). Picked
 * rows become drafts through `products.create` sync jobs, kicked right
 * away and otherwise drained by the cron; the page shows their progress.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { background } from "$lib/server/background";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import {
  drainSyncJobs,
  getActiveConnectorByKind,
  listJobs,
} from "$lib/server/connectors";
import {
  CREATE_JOB,
  importStagedProducts,
  listStagedProducts,
  productSyncEnabled,
} from "$lib/server/connectors/product-sync/engine";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can access this area.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const connector = await getActiveConnectorByKind(env.DB, "tonbab").catch(
    () => null,
  );
  const enabled = productSyncEnabled(connector);
  const q = url.searchParams.get("q") ?? "";
  const staged =
    connector && enabled
      ? await listStagedProducts(env.DB, connector.id, { q })
      : [];
  const jobs =
    connector && enabled
      ? (await listJobs(env.DB, connector.id, { limit: 20 }))
          .filter((j) => j.kind === CREATE_JOB)
          .slice(0, 8)
          .map((j) => ({
            id: j.id,
            status: j.status,
            count: Array.isArray(j.payload.items) ? j.payload.items.length : 0,
            result: j.result as Record<string, number> | null,
            createdAt: j.createdAt,
          }))
      : [];
  return { enabled, q, staged, jobs };
};

export const actions: Actions = {
  import: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const connector = await getActiveConnectorByKind(env.DB, "tonbab").catch(
      () => null,
    );
    if (!connector || !productSyncEnabled(connector)) {
      return fail(409, { error: m.shop_admin_err_sync_off() });
    }
    const ids = (await request.formData())
      .getAll("ids")
      .map((v) => String(v).trim())
      .filter(Boolean);
    if (ids.length === 0)
      return fail(400, { error: m.shop_admin_err_pick_product() });
    const jobIds = await importStagedProducts(env.DB, connector.id, ids);
    await logAudit(env.DB, locals.user.id, "product.import", connector.id, {
      source: "tonbab",
      count: ids.length,
    });
    background(
      platform,
      drainSyncJobs(
        { env, content: locals.content },
        { limit: 5, budgetMs: 20_000 },
      ),
    );
    return { success: true, queued: ids.length, jobIds };
  },
};
