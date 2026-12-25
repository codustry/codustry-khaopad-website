/**
 * /admin/redirects — URL redirect manager and 404 log.
 *
 * Two views on one page (`?tab=`):
 *   - Redirects: every row in `redirects` (manual, CSV-imported, and the
 *     automatic ones left by product / collection / page slug renames),
 *     with add, delete, CSV import and CSV export (./export).
 *   - Not found: the most-hit 404 paths of the last 30 days that no
 *     redirect covers yet, each with "Create redirect" and "Dismiss".
 *
 * Editors and above: redirects are an SEO chore, like slugs themselves.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { parsePage } from "$lib/pagination";
import {
  deleteRedirect,
  dismissNotFound,
  listNotFound,
  listRedirects,
  normalizeFromPath,
  parseRedirectCsv,
  upsertRedirect,
  validateRedirect,
  type RedirectValidationError,
} from "$lib/server/seo/redirects";
import type { Actions, PageServerLoad } from "./$types";

const PAGE_SIZE = 50;
/** CSV uploads above this size are refused before parsing. */
const MAX_CSV_BYTES = 512 * 1024;

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can manage redirects.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const db = drizzle(env.DB);

  const tab = url.searchParams.get("tab") === "not-found" ? "not-found" : "";
  const q = url.searchParams.get("q")?.trim() ?? "";
  const page = parsePage(url.searchParams.get("page"));
  const [list, notFound] = await Promise.all([
    listRedirects(db, {
      q: tab === "" ? q : "",
      limit: PAGE_SIZE,
      offset: tab === "" ? (page - 1) * PAGE_SIZE : 0,
    }),
    listNotFound(db, {
      days: 30,
      limit: 200,
      supportedLocales: (env.SUPPORTED_LOCALES ?? "en,th")
        .split(",")
        .map((l) => l.trim()),
    }),
  ]);

  // "Create redirect" on a 404 row links back here with ?from=.
  const prefillFrom = normalizeFromPath(url.searchParams.get("from") ?? "");

  return {
    tab,
    redirects: list.rows,
    total: list.total,
    notFound,
    page: tab === "" ? page : 1,
    pageSize: PAGE_SIZE,
    prefillFrom,
  };
};

function guard(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  return hasRole(locals.user, "editor");
}

export const actions: Actions = {
  create: async ({ request, locals, platform }) => {
    if (!guard(locals)) return fail(403, { error: "forbidden" as const });
    const env = platform?.env;
    if (!env) return fail(503, { error: "unavailable" as const });
    const fd = await request.formData();
    const from = String(fd.get("from") ?? "");
    const to = String(fd.get("to") ?? "");
    const statusCode = Number(fd.get("status") ?? 301);
    const result = validateRedirect({ from, to, statusCode });
    if (!result.ok) {
      return fail(400, { error: result.error, from, to, statusCode });
    }
    const db = drizzle(env.DB);
    await upsertRedirect(db, result.value, "manual");
    await logAudit(
      env.DB,
      locals.user!.id,
      "redirect.create",
      result.value.fromPath,
      {
        to: result.value.toPath,
        status: result.value.statusCode,
      },
    );
    return { created: result.value.fromPath };
  },

  delete: async ({ request, locals, platform }) => {
    if (!guard(locals)) return fail(403, { error: "forbidden" as const });
    const env = platform?.env;
    if (!env) return fail(503, { error: "unavailable" as const });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "invalid_from" as const });
    await deleteRedirect(drizzle(env.DB), id);
    await logAudit(env.DB, locals.user!.id, "redirect.delete", id, {});
    return { deleted: true };
  },

  import: async ({ request, locals, platform }) => {
    if (!guard(locals)) return fail(403, { error: "forbidden" as const });
    const env = platform?.env;
    if (!env) return fail(503, { error: "unavailable" as const });
    const fd = await request.formData();
    const file = fd.get("file");
    if (!(file instanceof File) || file.size === 0) {
      return fail(400, { importError: "empty" as const });
    }
    if (file.size > MAX_CSV_BYTES) {
      return fail(400, { importError: "too_large" as const });
    }
    const parsed = parseRedirectCsv(await file.text());
    const db = drizzle(env.DB);
    for (const value of parsed.valid) {
      await upsertRedirect(db, value, "import");
    }
    await logAudit(env.DB, locals.user!.id, "redirect.import", "csv", {
      imported: parsed.valid.length,
      rejected: parsed.errors.length,
    });
    return {
      imported: parsed.valid.length,
      importErrors: parsed.errors.slice(0, 20) as Array<{
        line: number;
        error: RedirectValidationError | "too_many_rows";
      }>,
      rejected: parsed.errors.length,
    };
  },

  dismiss: async ({ request, locals, platform }) => {
    if (!guard(locals)) return fail(403, { error: "forbidden" as const });
    const env = platform?.env;
    if (!env) return fail(503, { error: "unavailable" as const });
    const fd = await request.formData();
    const path = String(fd.get("path") ?? "");
    if (path) await dismissNotFound(drizzle(env.DB), path);
    return { dismissed: true };
  },
};
