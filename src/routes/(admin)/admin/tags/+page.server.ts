import { dbErrorMessage } from "$lib/db-error";
import { error, fail, redirect } from "@sveltejs/kit";
import { canManageTaxonomy } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { slugify } from "$lib/utils";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  let items = await locals.content.listTags();
  // A taxonomy is a short list: search over the loaded rows.
  const search = url.searchParams.get("q")?.trim().toLowerCase();
  if (search) {
    items = items.filter((item) =>
      [
        item.slug,
        item.localizations.en?.name,
        item.localizations.th?.name,
      ].some((v) => v?.toLowerCase().includes(search)),
    );
  }
  return { items, canManage: canManageTaxonomy(locals.user) };
};

function requireTaxonomyManager(locals: App.Locals) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!canManageTaxonomy(locals.user)) {
    throw error(403, "Only editors+ can manage tags");
  }
}

export const actions: Actions = {
  create: async ({ request, locals, platform }) => {
    requireTaxonomyManager(locals);
    const form = await request.formData();
    const nameEn = String(form.get("name_en") ?? "").trim();
    const nameTh = String(form.get("name_th") ?? "").trim();
    const slugInput = String(form.get("slug") ?? "").trim();

    if (!nameEn) {
      return fail(400, {
        error: "English name is required.",
        values: { nameEn, nameTh, slugInput },
      });
    }

    const slug = slugify(slugInput || nameEn);
    if (!slug) {
      return fail(400, {
        error:
          "Slug could not be derived — provide an English name or explicit ASCII slug.",
        values: { nameEn, nameTh, slugInput },
      });
    }

    try {
      await locals.content.createTag({
        slug,
        localizations: {
          en: { name: nameEn },
          ...(nameTh ? { th: { name: nameTh } } : {}),
        },
      });
    } catch (err) {
      return fail(400, {
        error:
          err instanceof Error ? dbErrorMessage(err) : "Failed to create tag",
        values: { nameEn, nameTh, slugInput },
      });
    }
    if (platform?.env?.DB && locals.user) {
      await logAudit(platform.env.DB, locals.user.id, "tag.create", slug, {
        nameEn,
      });
    }
    return { ok: true };
  },

  update: async ({ request, locals, platform }) => {
    requireTaxonomyManager(locals);
    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });

    const nameEn = String(form.get("name_en") ?? "").trim();
    const nameTh = String(form.get("name_th") ?? "").trim();
    const slugInput = String(form.get("slug") ?? "").trim();

    if (!nameEn) return fail(400, { error: "English name is required." });

    try {
      await locals.content.updateTag(id, {
        slug: slugInput ? slugify(slugInput) : undefined,
        localizations: {
          en: { name: nameEn },
          ...(nameTh ? { th: { name: nameTh } } : {}),
        },
      });
    } catch (err) {
      return fail(400, {
        error: err instanceof Error ? dbErrorMessage(err) : "Failed to update",
      });
    }
    if (platform?.env?.DB && locals.user) {
      await logAudit(platform.env.DB, locals.user.id, "tag.update", id, {
        nameEn,
      });
    }
    return { ok: true };
  },

  delete: async ({ request, locals, platform }) => {
    requireTaxonomyManager(locals);
    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    await locals.content.deleteTag(id);
    if (platform?.env?.DB && locals.user) {
      await logAudit(platform.env.DB, locals.user.id, "tag.delete", id, {});
    }
    return { ok: true };
  },
};
