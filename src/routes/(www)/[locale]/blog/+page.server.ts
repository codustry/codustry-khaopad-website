import { background } from "$lib/server/background";
import { toLocale, SUPPORTED_LOCALES } from "$lib/i18n";
import { canonicalUrl, resolveOrigin, type PageSeo } from "$lib/seo";
import {
  trackView,
  logSearch,
  trackVisitorSource,
} from "$lib/server/analytics";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import type { Locale } from "$lib/server/content/types";
import { pageCount, parsePage } from "$lib/pagination";
import { storefrontQueryExpansions } from "$lib/server/search/synonyms";
import { drizzle } from "drizzle-orm/d1";
import * as m from "$lib/paraglide/messages";
import { listingPageTitle } from "$lib/seo/title-template";
import type { PageServerLoad } from "./$types";

const PAGE_SIZE = 20;

export const load: PageServerLoad = async ({
  locals,
  params,
  url,
  request,
  cookies,
  platform,
}) => {
  const locale = toLocale(params.locale);

  const categorySlug = url.searchParams.get("category")?.trim() || null;
  const tagSlug = url.searchParams.get("tag")?.trim() || null;
  const q = url.searchParams.get("q")?.trim() || null;
  const page = q ? 1 : parsePage(url.searchParams.get("page"));

  // Resolve slugs → IDs (categories/tags lists are small; in-memory scan is fine).
  const [categories, tags] = await Promise.all([
    locals.content.listCategories(),
    locals.content.listTags(),
  ]);

  const activeCategory = categorySlug
    ? (categories.find((c) => c.slug === categorySlug) ?? null)
    : null;
  const activeTag = tagSlug
    ? (tags.find((t) => t.slug === tagSlug) ?? null)
    : null;

  // Search and filter are independent surfaces:
  //   - With ?q=, we run FTS5 and ignore category/tag filters (the
  //     search ordering is BM25-based; mixing in filters would be
  //     surprising). Matched articles are then hydrated to the
  //     same ArticleRecord shape the index expects.
  //   - Without ?q=, the existing list/filter path runs unchanged.
  let articles;
  let searchHits = null;

  if (q) {
    // A search failure is an empty result, not a 500 (public input;
    // matches /search).
    // Admin-managed synonyms widen the query (never throws).
    const expansions = platform?.env?.DB
      ? await storefrontQueryExpansions(drizzle(platform.env.DB), q)
      : [];
    searchHits = await locals.content
      .searchArticles(q, {
        locale,
        onlyPublished: true,
        onlyPublishedStatus: true,
        limit: 30,
        expansions,
      })
      .catch((err) => {
        console.error("blog: article search failed", err);
        return [];
      });

    // Hydrate matched articles to ArticleRecord. Order by FTS rank
    // (already returned by searchArticles), de-duped by article id
    // since one article can match in multiple locales.
    const seenIds = new Set<string>();
    const orderedIds: string[] = [];
    for (const hit of searchHits) {
      if (seenIds.has(hit.articleId)) continue;
      seenIds.add(hit.articleId);
      orderedIds.push(hit.articleId);
    }
    const fullArticles = await Promise.all(
      orderedIds.map((id) => locals.content.getArticle(id)),
    );
    const items = fullArticles.filter((a): a is NonNullable<typeof a> =>
      Boolean(a),
    );
    articles = { items, total: items.length, page: 1, limit: items.length };
  } else {
    articles = await locals.content.listArticles({
      status: "published",
      onlyPublished: true,
      locale,
      page,
      limit: PAGE_SIZE,
      ...(activeCategory ? { categoryId: activeCategory.id } : {}),
      ...(activeTag ? { tagId: activeTag.id } : {}),
    });
  }

  // SEO: index page. If a search query is present we ask robots not
  // to index the no-result-friendly variant (?q=…) — only the bare
  // /blog should be a canonical search target.
  const settings = await locals.content.getSettings().catch(() => null);
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const blogPath = activeCategory
    ? `/${locale}/blog?category=${activeCategory.slug}`
    : activeTag
      ? `/${locale}/blog?tag=${activeTag.slug}`
      : `/${locale}/blog`;
  // Paginated index pages are self-canonical (page 2 is not a duplicate
  // of page 1); page 1 stays the bare URL.
  const pageSuffix =
    page > 1 ? `${blogPath.includes("?") ? "&" : "?"}page=${page}` : "";
  const canonical = canonicalUrl(origin, blogPath + pageSuffix);
  const alternates: Partial<Record<Locale, string>> = {};
  for (const l of SUPPORTED_LOCALES) {
    alternates[l] = canonicalUrl(
      origin,
      `/${l}/blog${page > 1 ? `?page=${page}` : ""}`,
    );
  }

  const filterLabel =
    activeCategory?.localizations[locale]?.name ??
    activeCategory?.slug ??
    activeTag?.localizations[locale]?.name ??
    activeTag?.slug ??
    null;

  const seo: PageSeo = {
    // v5.1 SF-14: localized, and through the site's title template.
    title: listingPageTitle(filterLabel ?? m.nav_blog({}, { locale }), {
      template: settings?.seoTitleTemplate,
      siteName: settings?.siteName ?? "Khao Pad",
    }),
    description: filterLabel
      ? m.seo_blog_filtered_description({ label: filterLabel }, { locale })
      : m.seo_blog_description(
          { site: settings?.siteName ?? "Khao Pad" },
          { locale },
        ),
    canonical,
    locale,
    alternates,
    ogType: "website",
    robots: q ? "noindex,follow" : undefined,
  };

  // v1.8: track the blog index view + log the search term (when set).
  // Search is itself functional, so the term gets logged regardless of
  // analytics consent — but only the page-view counter is consent-gated.
  if (platform?.env?.DB) {
    const consent = parseConsent(cookies.get(CONSENT_COOKIE));
    background(
      platform,
      trackView(
        platform.env.DB,
        { path: url.pathname, kind: "blog_index" },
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
    if (q) {
      background(
        platform,
        logSearch(platform.env.DB, q, articles.items.length === 0),
      );
    }
  }

  return {
    locale,
    articles,
    page,
    totalPages: q ? 1 : pageCount(articles.total, PAGE_SIZE),
    categories,
    tags,
    activeCategory,
    activeTag,
    q,
    searchHits,
    seo,
  };
};
