/**
 * /[locale]/search?q= — combined storefront search results page.
 *
 * Two sections from two indexes:
 *   - Products: products_fts (trigram, Thai-substring-capable) via
 *     searchProducts() — active products only, and only while the
 *     optional shop plugin is switched on.
 *   - Articles: articles_fts via locals.content.searchArticles(),
 *     hydrated to ArticleRecord the same way /blog?q= does.
 * Both halves are widened by the admin synonym list
 * ($lib/server/search/synonyms).
 */
import { background } from "$lib/server/background";
import { toLocale } from "$lib/i18n";
import { canonicalUrl, resolveOrigin, type PageSeo } from "$lib/seo";
import { logSearch } from "$lib/server/analytics";
import { drizzle } from "drizzle-orm/d1";
import { searchProducts, MIN_QUERY_LENGTH } from "$plugins/shop/search";
import { storefrontQueryExpansions } from "$lib/server/search/synonyms";
import * as m from "$lib/paraglide/messages";
import { listingPageTitle } from "$lib/seo/title-template";
import { isShopEnabled, requestSettings } from "$lib/server/plugins/enabled";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({
  locals,
  params,
  url,
  platform,
}) => {
  const locale = toLocale(params.locale);
  const q = url.searchParams.get("q")?.trim() || null;
  const tooShort = q !== null && q.length < MIN_QUERY_LENGTH;
  // Shop plugin off: articles only, the products index is not queried.
  const shopOn = await isShopEnabled(locals);

  let products: Awaited<ReturnType<typeof searchProducts>> = [];
  let articles: NonNullable<
    Awaited<ReturnType<typeof locals.content.getArticle>>
  >[] = [];

  if (q && !tooShort) {
    // Each half is independently fallible — FTS indexes can drift into a
    // state where MATCH throws (`D1_ERROR: internal error`; hit live on
    // the demo when its nightly reset wrote article rows without the FTS
    // sync). One broken index must degrade its own section to empty, not
    // 500 the whole search page.
    //
    // Admin-managed synonyms ("น้ำหอม" ↔ "perfume") widen both halves;
    // the lookup never throws (no table / no rows = nothing added).
    const expansions = platform?.env?.DB
      ? await storefrontQueryExpansions(drizzle(platform.env.DB), q)
      : [];
    const [productHits, articleHits] = await Promise.all([
      (shopOn && platform?.env?.DB
        ? searchProducts(drizzle(platform.env.DB), {
            query: q,
            locale,
            limit: 12,
            expansions,
          })
        : Promise.resolve([])
      ).catch((err) => {
        console.error("search: products index failed", err);
        return [];
      }),
      locals.content
        .searchArticles(q, {
          locale,
          onlyPublished: true,
          onlyPublishedStatus: true,
          limit: 10,
          expansions,
        })
        .catch((err) => {
          console.error("search: articles index failed", err);
          return [];
        }),
    ]);
    products = productHits;

    // Hydrate article hits to ArticleRecord, keeping FTS rank order and
    // de-duping by article id (one article can match in both locales) —
    // same idiom as /blog?q=.
    const seen = new Set<string>();
    const orderedIds: string[] = [];
    for (const hit of articleHits) {
      if (seen.has(hit.articleId)) continue;
      seen.add(hit.articleId);
      orderedIds.push(hit.articleId);
    }
    const full = await Promise.all(
      orderedIds.map((id) => locals.content.getArticle(id)),
    );
    articles = full.filter((a): a is NonNullable<typeof a> => Boolean(a));

    if (platform?.env?.DB) {
      background(
        platform,
        logSearch(
          platform.env.DB,
          q,
          products.length === 0 && articles.length === 0,
        ),
      );
    }
  }

  // SEO: search results pages must not be indexed. Google's guidance
  // ("SEO starter guide" / Search Essentials: "block crawling of ...
  // search results pages, which provide little value to users coming
  // from search results") — noindex, but `follow` so link equity still
  // flows through to the product/article pages listed here.
  const settings = await requestSettings(locals);
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const seo: PageSeo = {
    // v5.1 SF-14: localized, and through the site's title template.
    title: listingPageTitle(q || m.seo_search_title({}, { locale }), {
      template: settings?.seoTitleTemplate,
      siteName: settings?.siteName ?? "Khao Pad",
    }),
    description: m.seo_search_description(
      { site: settings?.siteName ?? "Khao Pad" },
      { locale },
    ),
    canonical: canonicalUrl(origin, `/${locale}/search`),
    locale,
    ogType: "website",
    robots: "noindex,follow",
  };

  return { locale, q, tooShort, hasShop: shopOn, products, articles, seo };
};
