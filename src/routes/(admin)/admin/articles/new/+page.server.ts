import { dbErrorMessage } from "$lib/db-error";
import { fail, isRedirect, redirect } from "@sveltejs/kit";
import { requireAuthor } from "$lib/server/auth/require";
import { generateSlugFromTitle, slugify } from "$lib/utils";
import { logAudit } from "$lib/server/audit";
import type { Actions, PageServerLoad } from "./$types";
import {
  ARTICLE_STATUSES,
  INVALID_PUBLISHED_AT_ERROR,
  INVALID_STATUS_ERROR,
  isPartialLocalization,
  PARTIAL_TH_ERROR,
  pickEnum,
  readPublishedAt,
} from "$lib/server/admin/editor-form";

export const load: PageServerLoad = async ({ locals }) => {
  requireAuthor(locals);
  const [categories, tags] = await Promise.all([
    locals.content.listCategories(),
    locals.content.listTags(),
  ]);
  return { categories, tags };
};

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    const user = requireAuthor(locals);

    const form = await request.formData();
    const titleEn = String(form.get("title_en") ?? "").trim();
    const excerptEn = String(form.get("excerpt_en") ?? "").trim();
    const bodyEn = String(form.get("body_en") ?? "");
    const seoTitleEn = String(form.get("seo_title_en") ?? "").trim();
    const seoDescriptionEn = String(
      form.get("seo_description_en") ?? "",
    ).trim();
    const titleTh = String(form.get("title_th") ?? "").trim();
    const excerptTh = String(form.get("excerpt_th") ?? "").trim();
    const bodyTh = String(form.get("body_th") ?? "");
    const seoTitleTh = String(form.get("seo_title_th") ?? "").trim();
    const seoDescriptionTh = String(
      form.get("seo_description_th") ?? "",
    ).trim();
    const slugInput = String(form.get("slug") ?? "").trim();
    const coverMediaId = String(form.get("cover_media_id") ?? "").trim();
    const categoryId = String(form.get("category_id") ?? "").trim();
    const tagIds = form
      .getAll("tag_ids")
      .map((v) => String(v).trim())
      .filter(Boolean);
    const statusParsed = pickEnum(
      form.get("status"),
      ARTICLE_STATUSES,
      "draft",
    );
    const status = statusParsed ?? "draft";
    const publishedAtLocal = String(
      form.get("published_at_local") ?? "",
    ).trim();
    const commentsModeRaw = String(form.get("comments_mode") ?? "inherit");
    const commentsMode = (
      ["inherit", "on", "off"].includes(commentsModeRaw)
        ? commentsModeRaw
        : "inherit"
    ) as "inherit" | "on" | "off";

    if (!titleEn || !bodyEn) {
      return fail(400, {
        error: "English title and body are required.",
        values: {
          titleEn,
          excerptEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          excerptTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          status,
          coverMediaId,
          categoryId,
          tagIds,
          publishedAtLocal,
        },
      });
    }

    const values = {
      titleEn,
      excerptEn,
      bodyEn,
      seoTitleEn,
      seoDescriptionEn,
      titleTh,
      excerptTh,
      bodyTh,
      seoTitleTh,
      seoDescriptionTh,
      slugInput,
      status,
      coverMediaId,
      categoryId,
      tagIds,
      publishedAtLocal,
    };
    if (!statusParsed) {
      return fail(400, { error: INVALID_STATUS_ERROR, values });
    }
    if (
      isPartialLocalization({
        title: titleTh,
        body: bodyTh,
        others: [excerptTh, seoTitleTh, seoDescriptionTh],
      })
    ) {
      return fail(400, { error: PARTIAL_TH_ERROR, values });
    }
    const publishedAtParsed = readPublishedAt(form);
    if (!publishedAtParsed.ok) {
      return fail(400, { error: INVALID_PUBLISHED_AT_ERROR, values });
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
          excerptEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          excerptTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          status,
          coverMediaId,
          categoryId,
          tagIds,
          publishedAtLocal,
        },
      });
    }

    // publishedAt resolution:
    //   - explicit datetime from the form wins (read in the browser's zone via
    //     the posted tz offset, stored as ISO)
    //   - otherwise: published → now(), draft/archived → null
    const publishedAt =
      publishedAtParsed.iso ??
      (status === "published" ? new Date().toISOString() : undefined);

    try {
      const article = await locals.content.createArticle({
        slug,
        authorId: user.id,
        actorId: user.id,
        status,
        coverMediaId: coverMediaId || undefined,
        categoryId: categoryId || undefined,
        tagIds: tagIds.length ? tagIds : undefined,
        publishedAt,
        commentsMode,
        localizations: {
          en: {
            title: titleEn,
            excerpt: excerptEn,
            body: bodyEn,
            seoTitle: seoTitleEn || undefined,
            seoDescription: seoDescriptionEn || undefined,
          },
          ...(titleTh && bodyTh
            ? {
                th: {
                  title: titleTh,
                  excerpt: excerptTh,
                  body: bodyTh,
                  seoTitle: seoTitleTh || undefined,
                  seoDescription: seoDescriptionTh || undefined,
                },
              }
            : {}),
        },
      });
      if (platform?.env?.DB) {
        await logAudit(platform.env.DB, user.id, "article.create", article.id, {
          slug: article.slug,
          status: article.status,
        });
      }
      throw redirect(303, `/admin/articles/${article.id}`);
    } catch (err) {
      // `redirect()` throws a `Redirect` object, NOT a `Response` — the
      // previous `instanceof Response` guard never matched, so the
      // success redirect was swallowed by this catch and every
      // successful creation reported "Failed to create article" while
      // the article silently existed. Retrying then hit the slug's
      // UNIQUE constraint, surfacing a raw D1 error.
      if (isRedirect(err)) throw err;
      return fail(400, {
        // A slug collision is the one failure a user can actually fix
        // themselves — name it, instead of leaking the raw D1 error
        // ("D1_ERROR: UNIQUE constraint failed: articles.slug").
        error:
          err instanceof Error &&
          /UNIQUE constraint failed: articles\.slug/.test(dbErrorMessage(err))
            ? `An article with the slug "${slug}" already exists. Change the title or set a different slug.`
            : err instanceof Error
              ? err.message
              : "Failed to create article",
        values: {
          titleEn,
          excerptEn,
          bodyEn,
          seoTitleEn,
          seoDescriptionEn,
          titleTh,
          excerptTh,
          bodyTh,
          seoTitleTh,
          seoDescriptionTh,
          slugInput,
          status,
          coverMediaId,
          categoryId,
          tagIds,
          publishedAtLocal,
        },
      });
    }
  },
};
