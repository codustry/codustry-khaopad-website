import { dbErrorMessage } from "$lib/db-error";
import { background } from "$lib/server/background";
import { error, fail, redirect } from "@sveltejs/kit";
import {
  canDeleteArticle,
  canEditArticle,
  canPublish,
} from "$lib/server/auth/permissions";
import { logAudit, type AuditAction } from "$lib/server/audit";
import { requireAuthor } from "$lib/server/auth/require";
import { AnalyticsService } from "$lib/server/analytics";
import { dispatchEvent } from "$lib/server/webhooks";
import { slugify } from "$lib/utils";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import type { ArticleUpdateInput } from "$lib/server/content/types";
import type { Actions, PageServerLoad } from "./$types";
import {
  ARTICLE_STATUSES,
  INVALID_PUBLISHED_AT_ERROR,
  INVALID_STATUS_ERROR,
  isPartialLocalization,
  PARTIAL_TH_ERROR,
  pickEnum,
  readPublishedAt,
  keepStoredPublishedAt,
} from "$lib/server/admin/editor-form";

export const load: PageServerLoad = async ({ locals, params, platform }) => {
  requireAuthor(locals);
  const article = await locals.content.getArticle(params.id);
  if (!article) throw error(404, "Article not found");
  if (!canEditArticle(locals.user, article.authorId)) {
    throw error(403, "You are not allowed to edit this article");
  }
  const [categories, tags] = await Promise.all([
    locals.content.listCategories(),
    locals.content.listTags(),
  ]);

  // v1.8: 30-day sparkline of public views for this article. Sums
  // across every locale path (/{locale}/blog/{slug}) so the editor
  // sees one number per day, not two.
  let sparkline: Array<{ date: string; count: number }> = [];
  let totalViews = 0;
  if (platform?.env?.DB) {
    try {
      const analytics = new AnalyticsService(platform.env.DB);
      const series = await Promise.all(
        SUPPORTED_LOCALES.map((l) =>
          analytics.sparkline(`/${l}/blog/${article.slug}`, 30),
        ),
      );
      // Merge: same date keys across locales, sum counts.
      const merged = new Map<string, number>();
      for (const s of series) {
        for (const p of s) {
          merged.set(p.date, (merged.get(p.date) ?? 0) + p.count);
        }
      }
      sparkline = [...merged.entries()]
        .map(([date, count]) => ({ date, count }))
        .sort((a, b) => a.date.localeCompare(b.date));
      totalViews = sparkline.reduce((s, p) => s + p.count, 0);
    } catch {
      // best-effort
    }
  }

  // v3.4 federation: load current product refs + a small list of
  // active products for the editor's picker. Only when the shop
  // plugin is enabled (fails silently otherwise — a Khao Pad install
  // without shop shows an empty picker).
  let productRefs: Array<{
    productId: string;
    refKind: "featured" | "mentioned" | "promoted";
    productTitle: string | null;
    productSlug: string | null;
  }> = [];
  let productChoices: Array<{ id: string; title: string; slug: string }> = [];
  if (platform?.env?.DB) {
    try {
      const { listRefsForArticle } = await import("$plugins/shop/federation");
      const refs = await listRefsForArticle(platform.env.DB, article.id);
      productRefs = refs.map((r) => ({
        productId: r.productId,
        refKind: r.refKind,
        productTitle: r.product?.title ?? null,
        productSlug: r.product?.slug ?? null,
      }));
      // Editor picker: up to 100 active products, English titles.
      const { ShopService } = await import("$plugins/shop/service");
      const svc = new ShopService(platform.env.DB);
      const products = await svc.listProducts({
        status: "active",
        limit: 100,
      });
      productChoices = products.map((p) => ({
        id: p.id,
        title: p.title,
        slug: p.slug,
      }));
    } catch {
      // Shop plugin not enabled or an unrelated failure — leave arrays empty.
    }
  }

  return {
    article,
    categories,
    tags,
    sparkline,
    totalViews,
    productRefs,
    productChoices,
  };
};

export const actions: Actions = {
  saveProductRefs: async ({ request, locals, params, platform }) => {
    const user = requireAuthor(locals);
    const existing = await locals.content.getArticle(params.id);
    if (!existing) return fail(404, { error: "Article not found" });
    if (!canEditArticle(user, existing.authorId)) {
      return fail(403, { error: "Forbidden" });
    }
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });

    const form = await request.formData();
    // refs[]=productId:refKind format. Empty submissions clear all
    // refs — that's intended (unchecking every box in the editor).
    const raw = form.getAll("refs").map(String);
    const validKinds = new Set(["featured", "mentioned", "promoted"]);
    const refs: Array<{
      productId: string;
      refKind: "featured" | "mentioned" | "promoted";
    }> = [];
    for (const entry of raw) {
      const [productId, refKind] = entry.split(":");
      if (!productId || !validKinds.has(refKind ?? "")) continue;
      refs.push({
        productId,
        refKind: refKind as "featured" | "mentioned" | "promoted",
      });
    }

    // Validate every productId exists in shopProducts. Prevents
    // ghost-ref writes AND avoids leaking raw D1 constraint errors
    // back to the admin UI on typo.
    if (refs.length > 0) {
      try {
        const { drizzle } = await import("drizzle-orm/d1");
        const { inArray } = await import("drizzle-orm");
        const { shopProducts } = await import("$plugins/shop/schema");
        const uniqueIds = Array.from(new Set(refs.map((r) => r.productId)));
        const found = await drizzle(env.DB)
          .select({ id: shopProducts.id })
          .from(shopProducts)
          .where(inArray(shopProducts.id, uniqueIds))
          .all();
        const foundIds = new Set(found.map((p) => p.id));
        const missing = uniqueIds.filter((id) => !foundIds.has(id));
        if (missing.length > 0) {
          return fail(400, {
            error: `Unknown product id(s): ${missing.join(", ")}`,
          });
        }
      } catch {
        return fail(500, {
          error: "Could not validate products; try again.",
        });
      }
    }

    try {
      const { setRefs } = await import("$plugins/shop/federation");
      await setRefs(env.DB, {
        articleId: params.id,
        refs,
        createdBy: user.id,
      });
      return { success: true, refsSaved: refs.length };
    } catch {
      // Never echo raw D1/Drizzle errors to admin — they may reveal
      // internal column names or constraint details useful to an
      // attacker who already has admin access (defense in depth).
      return fail(500, { error: "Save failed." });
    }
  },

  save: async ({ request, locals, params, platform }) => {
    const user = requireAuthor(locals);
    const existing = await locals.content.getArticle(params.id);
    if (!existing) return fail(404, { error: "Article not found" });
    if (!canEditArticle(user, existing.authorId)) {
      return fail(403, { error: "Forbidden" });
    }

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
    const nextStatusParsed = pickEnum(
      form.get("status"),
      ARTICLE_STATUSES,
      existing.status as (typeof ARTICLE_STATUSES)[number],
    );
    const nextStatus = nextStatusParsed ?? existing.status;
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
          status: nextStatus,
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
      status: nextStatus,
      coverMediaId,
      categoryId,
      tagIds,
      publishedAtLocal,
    };
    if (!nextStatusParsed) {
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

    if (
      nextStatus !== existing.status &&
      !canPublish(user) &&
      user.id !== existing.authorId
    ) {
      return fail(403, {
        error: "Only editors+ can change status on others' articles",
      });
    }

    // publishedAt resolution:
    //   - explicit datetime from form (read in the browser's zone, stored as
    //     ISO) wins
    //     when status is published/archived
    //   - draft always clears publishedAt
    //   - published with no form value falls back to existing or now()
    //   - archived keeps the existing value
    const explicitPublishedAt = keepStoredPublishedAt(
      publishedAtParsed.iso,
      existing.publishedAt,
    );
    const resolvedPublishedAt =
      nextStatus === "draft"
        ? null
        : nextStatus === "published"
          ? (explicitPublishedAt ??
            existing.publishedAt ??
            new Date().toISOString())
          : (explicitPublishedAt ?? existing.publishedAt);

    const update: ArticleUpdateInput = {
      status: nextStatus,
      coverMediaId: coverMediaId ? coverMediaId : null,
      categoryId: categoryId ? categoryId : null,
      tagIds,
      publishedAt: resolvedPublishedAt,
      commentsMode,
      actorId: user.id,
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
    };
    if (slugInput && slugify(slugInput) !== existing.slug) {
      update.slug = slugInput;
    }

    try {
      await locals.content.updateArticle(params.id, update);
    } catch (err) {
      return fail(400, {
        error: err instanceof Error ? dbErrorMessage(err) : "Failed to save",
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
          status: nextStatus,
          coverMediaId,
          categoryId,
          tagIds,
          publishedAtLocal,
        },
      });
    }

    // Audit: log a publish/unpublish event when status changed, plus a
    // generic update event for any save. Both rows make the timeline
    // useful when debugging "who published this and when?".
    if (platform?.env?.DB) {
      const actions: AuditAction[] = ["article.update"];
      if (existing.status !== nextStatus) {
        if (nextStatus === "published") actions.push("article.publish");
        else if (existing.status === "published")
          actions.push("article.unpublish");
      }
      for (const action of actions) {
        await logAudit(platform.env.DB, user.id, action, params.id, {
          slug: existing.slug,
          from: existing.status,
          to: nextStatus,
        });
      }
    }

    // v2.0d webhook fan-out. Fire-and-forget so the editor's save
    // returns immediately. The dispatcher writes a webhook_deliveries
    // row for every attempt, success or fail.
    if (existing.status !== nextStatus) {
      if (nextStatus === "published") {
        background(
          platform,
          dispatchEvent(locals.content, {
            event: "article.publish",
            payload: { id: params.id, slug: existing.slug },
          }),
        );
      } else if (existing.status === "published") {
        background(
          platform,
          dispatchEvent(locals.content, {
            event: "article.unpublish",
            payload: { id: params.id, slug: existing.slug },
          }),
        );
      }
    }
    return { ok: true };
  },

  togglePublish: async ({ locals, params, platform }) => {
    const user = requireAuthor(locals);
    const existing = await locals.content.getArticle(params.id);
    if (!existing) return fail(404, { error: "Article not found" });
    if (!canEditArticle(user, existing.authorId)) {
      return fail(403, { error: "Forbidden" });
    }
    if (!canPublish(user) && user.id !== existing.authorId) {
      return fail(403, { error: "Only editors+ can publish others' articles" });
    }

    const next = existing.status === "published" ? "draft" : "published";
    await locals.content.updateArticle(params.id, {
      status: next,
      publishedAt:
        next === "published"
          ? (existing.publishedAt ?? new Date().toISOString())
          : null,
    });
    if (platform?.env?.DB) {
      await logAudit(
        platform.env.DB,
        user.id,
        next === "published" ? "article.publish" : "article.unpublish",
        params.id,
        { slug: existing.slug },
      );
    }
    background(
      platform,
      dispatchEvent(locals.content, {
        event: next === "published" ? "article.publish" : "article.unpublish",
        payload: { id: params.id, slug: existing.slug },
      }),
    );
    return { ok: true, status: next };
  },

  delete: async ({ locals, params, platform }) => {
    const user = requireAuthor(locals);
    const existing = await locals.content.getArticle(params.id);
    if (!existing) return fail(404, { error: "Article not found" });
    if (!canDeleteArticle(user, existing.authorId)) {
      return fail(403, {
        error: "You are not allowed to delete this article",
      });
    }
    await locals.content.deleteArticle(params.id);
    if (platform?.env?.DB) {
      await logAudit(platform.env.DB, user.id, "article.delete", params.id, {
        slug: existing.slug,
      });
    }
    background(
      platform,
      dispatchEvent(locals.content, {
        event: "article.delete",
        payload: { id: params.id, slug: existing.slug },
      }),
    );
    throw redirect(303, "/admin/articles");
  },
};
