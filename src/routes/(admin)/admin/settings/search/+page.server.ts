/**
 * /admin/settings/search — search synonym groups.
 *
 * Each group is a list of interchangeable terms; storefront product and
 * article search expand a query with every other term of a matching
 * group ($lib/search/synonyms). Admin+ (same gate as site settings):
 * synonyms change what every shopper sees in search results.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { canManageSettings } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import {
  createSynonymGroup,
  deleteSynonymGroup,
  listSynonymGroups,
  updateSynonymGroup,
  SynonymInputError,
} from "$lib/server/search/synonyms";
import type { Actions, PageServerLoad } from "./$types";

function requireManager(locals: App.Locals) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins can manage search synonyms");
  }
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  requireManager(locals);
  const env = platform?.env;
  if (!env?.DB) return { groups: [], platformReady: false };
  const groups = await listSynonymGroups(drizzle(env.DB)).catch(() => []);
  return { groups, platformReady: true };
};

/** Map a rejected write to a 400 with a stable code for the UI. */
function inputFailure(err: unknown, terms: string) {
  if (err instanceof SynonymInputError) {
    return fail(err.code === "not_found" ? 404 : 400, {
      error: err.message,
      code: err.code,
      terms,
    });
  }
  throw err;
}

export const actions: Actions = {
  create: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env?.DB) return fail(503, { error: "Database is not available." });
    const terms = String((await request.formData()).get("terms") ?? "");
    try {
      const group = await createSynonymGroup(drizzle(env.DB), terms);
      await logAudit(
        env.DB,
        locals.user!.id,
        "search_synonym.create",
        group.id,
        { terms: group.terms },
      );
      return { ok: true };
    } catch (err) {
      return inputFailure(err, terms);
    }
  },

  update: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env?.DB) return fail(503, { error: "Database is not available." });
    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    const terms = String(form.get("terms") ?? "");
    if (!id) return fail(400, { error: "Missing id", terms });
    try {
      const group = await updateSynonymGroup(drizzle(env.DB), id, terms);
      await logAudit(env.DB, locals.user!.id, "search_synonym.update", id, {
        terms: group.terms,
      });
      return { ok: true };
    } catch (err) {
      return inputFailure(err, terms);
    }
  },

  delete: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env?.DB) return fail(503, { error: "Database is not available." });
    const id = String((await request.formData()).get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    await deleteSynonymGroup(drizzle(env.DB), id);
    await logAudit(env.DB, locals.user!.id, "search_synonym.delete", id, {});
    return { ok: true };
  },
};
