import { background } from "$lib/server/background";
import { error, redirect } from "@sveltejs/kit";
import { renderMarkdown } from "$lib/markdown";
import { toLocale, SUPPORTED_LOCALES } from "$lib/i18n";
import {
  articleJsonLd,
  canonicalUrl,
  resolveOrigin,
  type PageSeo,
} from "$lib/seo";
import { applyTitleTemplate } from "$lib/seo/title-template";
import { expandBlocks } from "$lib/server/content/blocks";
import { trackView, trackVisitorSource } from "$lib/server/analytics";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import { commentsAllowedForArticle } from "$lib/server/comments";
import type { Locale } from "$lib/server/content/types";
import { isShopEnabled, requestSettings } from "$lib/server/plugins/enabled";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({
  locals,
  params,
  url,
  request,
  cookies,
  platform,
}) => {
  const locale = toLocale(params.locale);
  const article = await locals.content.getArticleBySlug(params.slug);

  // Slug-redirect handling: before throwing 404, see if this old slug
  // points at a renamed article. If so, 301 to the new canonical URL.
  if (!article) {
    const target = await locals.content.resolveSlugRedirect(params.slug);
    if (target) {
      throw redirect(301, `/${locale}/blog/${target}`);
    }
    throw error(404, "Article not found");
  }

  if (article.status !== "published") {
    throw error(404, "Article not found");
  }

  // Scheduled-publishing guard.
  if (article.publishedAt && new Date(article.publishedAt) > new Date()) {
    throw error(404, "Article not found");
  }

  // Slug is shared across locales; fall back to English (the canonical)
  // if the requested locale's content is missing.
  const localization =
    article.localizations[locale] ?? article.localizations.en;
  if (!localization) {
    throw error(404, "Article not available");
  }

  // Expand v1.7 reusable-block shortcodes before passing to `marked`.
  // Cheap no-op when the body has no `{{block:` substring.
  const expanded = await expandBlocks(
    localization.body,
    locals.content,
    locale,
  );

  // v3.4: rewrite :::product{slug=x} embeds into inline product cards
  // before markdown → HTML. Batch-hydrates all embedded slugs in one
  // D1 pass, then replaces every embed with an <a> card. Products
  // that don't resolve (deleted, archived) get a comment marker.
  //
  // Shop plugin off: no product cards and no related products. Embeds
  // resolve against an empty map, so they drop out as comment markers
  // rather than linking to product pages that 404.
  const shopOn = await isShopEnabled(locals);
  let expandedWithEmbeds = expanded;
  if (platform?.env?.DB) {
    const {
      extractEmbeds,
      hydrateProductEmbeds,
      replaceEmbedsWithPlaceholders,
    } = await import("$plugins/shop/federation");
    const slugs = extractEmbeds(expanded);
    if (slugs.length > 0) {
      const productsBySlug = shopOn
        ? await hydrateProductEmbeds(platform.env.DB, slugs)
        : new Map();
      expandedWithEmbeds = replaceEmbedsWithPlaceholders(
        expanded,
        productsBySlug,
        locale,
      );
    }
  }
  // Sanitised: raw HTML in a body is reduced to an allowlist.
  const htmlContent = renderMarkdown(expandedWithEmbeds);

  // v3.4: load related products declared via the shop plugin's
  // article_product_refs table. Rendered as a section below the
  // article body. Empty array when no refs exist — template no-ops.
  let relatedProducts: Awaited<
    ReturnType<typeof import("$plugins/shop/federation").listRefsForArticle>
  > = [];
  if (shopOn && platform?.env?.DB) {
    const { listRefsForArticle } = await import("$plugins/shop/federation");
    relatedProducts = await listRefsForArticle(platform.env.DB, article.id);
  }

  // SEO surface for the public article page.
  const settings = await requestSettings(locals);
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const canonical = canonicalUrl(origin, `/${locale}/blog/${article.slug}`);
  const alternates: Partial<Record<Locale, string>> = {};
  for (const l of SUPPORTED_LOCALES) {
    if (article.localizations[l]) {
      alternates[l] = canonicalUrl(origin, `/${l}/blog/${article.slug}`);
    }
  }
  const image = article.coverMediaId
    ? `${origin}/api/media/${article.coverMediaId}`
    : undefined;
  const seoTitle = localization.seoTitle ?? localization.title;
  const seoDescription =
    localization.seoDescription ?? localization.excerpt ?? undefined;

  const seo: PageSeo = {
    // Site title template (Settings); JSON-LD keeps the bare headline.
    title: applyTitleTemplate(seoTitle, {
      template: settings?.seoTitleTemplate,
      siteName: settings?.siteName,
    }),
    description: seoDescription,
    canonical,
    locale,
    alternates,
    image,
    ogType: "article",
    publishedTime: article.publishedAt ?? article.createdAt,
    modifiedTime: article.updatedAt,
    jsonLd: [
      articleJsonLd({
        url: canonical,
        headline: seoTitle,
        description: seoDescription,
        datePublished: article.publishedAt ?? article.createdAt,
        dateModified: article.updatedAt,
        // The article record has authorId but not the resolved name on
        // the public read path. Use the site name as a stable byline
        // attribution; resolving the user table on every public read
        // is a separate v1.7+ concern.
        authorName: settings?.siteName ?? "Khao Pad",
        image,
        publisherName: settings?.siteName ?? "Khao Pad",
      }),
    ],
  };

  // v1.8: bump the per-day counter for this article path. Best-effort
  // (no-op if consent.analytics is false). Don't await — we don't
  // want a slow D1 to delay the response.
  if (platform?.env?.DB) {
    const consent = parseConsent(cookies.get(CONSENT_COOKIE));
    background(
      platform,
      trackView(
        platform.env.DB,
        { path: url.pathname, kind: "article", refId: article.id },
        consent,
      ),
    );
    // Same consent gate; background() keeps the write alive past the
    // response. The referrer is reduced to an origin and the utm_*
    // values to bounded tokens inside trackVisitorSource — nothing
    // here forwards a full referring URL.
    background(
      platform,
      trackVisitorSource(
        platform.env.DB,
        {
          path: url.pathname,
          referrer: request.headers.get("referer"),
          params: url.searchParams,
          selfHost: url.hostname,
        },
        consent,
      ),
    );
  }

  // v2.0c — comments. Render approved comments below the article when
  // the dual-toggle says they're allowed. Always pass a `commentsOpen`
  // flag separately so the template can decide whether to show the
  // submission form.
  const commentsOpen = commentsAllowedForArticle(article, settings);
  const approvedComments = commentsOpen
    ? await locals.content.listComments({
        articleId: article.id,
        status: "approved",
        limit: 200,
      })
    : [];

  return {
    locale,
    title: localization.title,
    excerpt: localization.excerpt,
    htmlContent,
    publishedAt: article.publishedAt,
    createdAt: article.createdAt,
    slug: article.slug,
    articleId: article.id,
    coverMediaId: article.coverMediaId,
    seo,
    commentsOpen,
    comments: approvedComments.map((c) => ({
      id: c.id,
      authorName: c.authorName,
      body: c.body,
      submittedAt: c.submittedAt,
    })),
    relatedProducts: relatedProducts.map((r) => ({
      productId: r.productId,
      refKind: r.refKind,
      product: r.product,
    })),
  };
};
