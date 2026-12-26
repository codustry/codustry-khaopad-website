import { dbErrorMessage } from "$lib/db-error";
import { error, fail, isRedirect, redirect } from "@sveltejs/kit";
import { canManageTaxonomy } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { generateSlugFromTitle, slugify } from "$lib/utils";
import type { Actions, PageServerLoad } from "./$types";
import {
  INVALID_PUBLISHED_AT_ERROR,
  INVALID_STATUS_ERROR,
  isPartialLocalization,
  PAGE_STATUSES,
  PAGE_TEMPLATES,
  PARTIAL_TH_ERROR,
  pickEnum,
  readPublishedAt,
} from "$lib/server/admin/editor-form";

export const load: PageServerLoad = async ({ locals }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageTaxonomy(locals.user)) {
    throw error(403, "Editors and above can manage pages.");
  }
  return {};
};

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageTaxonomy(locals.user)) {
      return fail(403, { error: "Forbidden" });
    }
    const form = await request.formData();
    const titleEn = String(form.get("title_en") ?? "").trim();
    const bodyEn = String(form.get("body_en") ?? "");
    const seoTitleEn = String(form.get("seo_title_en") ?? "").trim();
    const seoDescriptionEn = String(
      form.get("seo_description_en") ?? "",
    ).trim();
    const titleTh = String(form.get("title_th") ?? "").trim();
    const bodyTh = String(form.get("body_th") ?? "");
    const seoTitleTh = String(form.get("seo_title_th") ?? "").trim();
    const seoDescriptionTh = String(
      form.get("seo_description_th") ?? "",
    ).trim();
    const slugInput = String(form.get("slug") ?? "").trim();
    const template =
      pickEnum(form.get("template"), PAGE_TEMPLATES, "default") ?? "default";
    const statusParsed = pickEnum(form.get("status"), PAGE_STATUSES, "draft");
    const status = statusParsed ?? "draft";
    const publishedAtLocal = String(
      form.get("published_at_local") ?? "",
    ).trim();

    if (!titleEn || !bodyEn) {
      return fail(400, {
        error: "English title and body are required.",
        values: {
          titleEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          template,
          status,
          publishedAtLocal,
        },
      });
    }

    let slug: string;
    try {
      slug = slugInput ? slugify(slugInput) : generateSlugFromTitle(titleEn);
      if (!slug) throw new Error("Empty slug");
    } catch {
      return fail(400, {
        error: "Slug could not be derived — provide an explicit ASCII slug.",
        values: {
          titleEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          template,
          status,
          publishedAtLocal,
        },
      });
    }

    const values = {
      titleEn,
      bodyEn,
      seoTitleEn,
      seoDescriptionEn,
      titleTh,
      bodyTh,
      seoTitleTh,
      seoDescriptionTh,
      slugInput,
      template,
      status,
      publishedAtLocal,
    };
    if (!statusParsed) {
      return fail(400, { error: INVALID_STATUS_ERROR, values });
    }
    if (
      isPartialLocalization({
        title: titleTh,
        body: bodyTh,
        others: [seoTitleTh, seoDescriptionTh],
      })
    ) {
      return fail(400, { error: PARTIAL_TH_ERROR, values });
    }
    const publishedAtParsed = readPublishedAt(form);
    if (!publishedAtParsed.ok) {
      return fail(400, { error: INVALID_PUBLISHED_AT_ERROR, values });
    }

    const publishedAt =
      publishedAtParsed.iso ??
      (status === "published" ? new Date().toISOString() : null);

    try {
      const page = await locals.content.createPage({
        slug,
        template,
        status,
        publishedAt,
        authorId: locals.user.id,
        localizations: {
          en: {
            title: titleEn,
            body: bodyEn,
            seoTitle: seoTitleEn || undefined,
            seoDescription: seoDescriptionEn || undefined,
          },
          ...(titleTh && bodyTh
            ? {
                th: {
                  title: titleTh,
                  body: bodyTh,
                  seoTitle: seoTitleTh || undefined,
                  seoDescription: seoDescriptionTh || undefined,
                },
              }
            : {}),
        },
      });
      if (platform?.env?.DB) {
        await logAudit(
          platform.env.DB,
          locals.user.id,
          "settings.update",
          page.id,
          { kind: "page.create", slug: page.slug, status: page.status },
        );
      }
      throw redirect(303, `/admin/pages/${page.id}`);
    } catch (err) {
      // `redirect()` throws a `Redirect` object, not a `Response`; the
      // old guard never matched and the success redirect was reported
      // as "Failed to create page". Same bug as articles/new.
      if (isRedirect(err)) throw err;
      return fail(400, {
        error:
          err instanceof Error &&
          /UNIQUE constraint failed: pages\.slug/.test(dbErrorMessage(err))
            ? `A page with this slug already exists. Change the title or set a different slug.`
            : err instanceof Error
              ? err.message
              : "Failed to create page",
        values: {
          titleEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          template,
          status,
          publishedAtLocal,
        },
      });
    }
  },
};
