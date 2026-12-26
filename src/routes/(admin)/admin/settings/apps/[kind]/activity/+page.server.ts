import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { and, desc, eq } from "drizzle-orm";
import { canManageSettings } from "$lib/server/auth/permissions";
import {
  cancelJob,
  getActiveConnectorByKind,
  getConnectorManifest,
  listJobs,
  localized,
  retryJob,
} from "$lib/server/connectors";
import { syncLog } from "$lib/server/sync/schema";
import { getLocale } from "$lib/paraglide/runtime";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

const PAGE = 50;

/**
 * /admin/settings/apps/[kind]/activity — error inbox (failed and dead
 * jobs, with Retry and Dismiss), recent jobs, and the activity log
 * (sync_log rows for this connector). `?errors=1` shows log errors only.
 */
export const load: PageServerLoad = async ({
  locals,
  platform,
  params,
  url,
}) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) throw error(403, "Admins only");
  const manifest = getConnectorManifest(params.kind);
  if (!manifest) throw error(404, "Unknown connector");
  const d1 = platform?.env?.DB;
  const errorsOnly = url.searchParams.get("errors") === "1";
  const install = d1 ? await getActiveConnectorByKind(d1, manifest.id) : null;
  const [inbox, jobs, log] = d1
    ? await Promise.all([
        install
          ? listJobs(d1, install.id, {
              statuses: ["failed", "dead"],
              limit: PAGE,
            })
          : [],
        install ? listJobs(d1, install.id, { limit: 20 }) : [],
        drizzle(d1)
          .select()
          .from(syncLog)
          .where(
            errorsOnly
              ? and(
                  eq(syncLog.source, manifest.id),
                  eq(syncLog.result, "error"),
                )
              : eq(syncLog.source, manifest.id),
          )
          .orderBy(desc(syncLog.createdAt))
          .limit(PAGE)
          .all(),
      ])
    : [[], [], []];
  const jobShape = (j: (typeof jobs)[number]) => ({
    id: j.id,
    kind: j.kind,
    status: j.status,
    attempts: j.attempts,
    lastError: j.lastError,
    nextAttemptAt: j.nextAttemptAt,
    updatedAt: j.updatedAt,
  });
  return {
    kind: manifest.id,
    name: localized(manifest.name, getLocale()),
    connected: Boolean(install),
    errorsOnly,
    inbox: inbox.map(jobShape),
    jobs: jobs.map(jobShape),
    log: log.map((r) => ({
      id: r.id,
      direction: r.direction,
      action: r.action,
      result: r.result,
      externalId: r.externalId,
      detail: r.detail,
      createdAt: r.createdAt,
    })),
  };
};

async function ctx(
  locals: App.Locals,
  platform: App.Platform | undefined,
  kind: string,
) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) throw error(403, "Admins only");
  const d1 = platform?.env?.DB;
  if (!d1) throw error(503, "Platform not ready");
  const install = await getActiveConnectorByKind(d1, kind);
  if (!install) throw error(404, "Not connected");
  return { d1, install, userId: locals.user.id };
}

export const actions: Actions = {
  retry: async ({ request, locals, platform, params }) => {
    const { d1, install, userId } = await ctx(locals, platform, params.kind);
    const id = String((await request.formData()).get("jobId") ?? "");
    if (!(await retryJob(d1, install.id, id, userId))) {
      return fail(400, { error: m.admin_apps_err_job_retry() });
    }
    return { ok: true };
  },
  dismiss: async ({ request, locals, platform, params }) => {
    const { d1, install, userId } = await ctx(locals, platform, params.kind);
    const id = String((await request.formData()).get("jobId") ?? "");
    if (!(await cancelJob(d1, install.id, id, userId))) {
      return fail(400, { error: m.admin_apps_err_job_dismiss() });
    }
    return { ok: true };
  },
};
