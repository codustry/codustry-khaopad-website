/**
 * Builds the entries of one child sitemap: `/sitemap-{locale}.xml` (page
 * 1) or `/sitemap-{locale}-{n}.xml` (page n).
 *
 * Page 1 carries everything small: the home and index pages, static
 * pages, collections, blog categories and tags, the deployment's
 * `setSitemapSource` URLs, and the first PAGE_SIZE products and articles.
 * Page n carries products and articles n. The sitemap index lists as many
 * pages as the larger of the two needs, so a catalogue is no longer cut
 * off at a fixed cap.
 *
 * Products and collections are listed only while the optional shop
 * plugin is switched on: with it off those routes 404. URLs a site
 * registers itself (setSitemapSource) are listed either way.
 */
import { runSitemapSource } from "$lib/server/sitemap-source";
import { isShopEnabled } from "$lib/server/plugins/enabled";
import type { Locale } from "$lib/server/content/types";
import {
  countProducts,
  latestUpdates,
  listCollections,
  listProducts,
  listTaxonomy,
  type Latest,
  type SitemapItem,
} from "./data";
import { maxIso, type SitemapEntry } from "./render";

/** Products and articles per child sitemap page. */
export const PAGE_SIZE = 500;

export type BuildContext = {
  locale: Locale;
  /** Every locale the site serves (for alternates). */
  locales: readonly Locale[];
  origin: string;
  locals: App.Locals;
  platform: App.Platform | undefined;
};

const mediaPath = (id: string | null) =>
  id ? [`/api/media/${id}`] : undefined;

function alternatesFor(
  locales: readonly string[],
  have: readonly string[],
  path: (l: string) => string,
) {
  return locales
    .filter((l) => have.includes(l))
    .map((l) => ({ locale: l, path: path(l) }));
}

/** Best-effort: a missing shop table or a D1 hiccup yields `fallback`. */
async function safe<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback;
  }
}

async function articlePage(ctx: BuildContext, page: number) {
  return ctx.locals.content.listArticles({
    status: "published",
    onlyPublished: true,
    locale: ctx.locale,
    page,
    limit: PAGE_SIZE,
  });
}

/** How many child sitemap pages `locale` needs (at least 1). */
export async function sitemapPageCount(ctx: BuildContext): Promise<number> {
  const d1 = ctx.platform?.env?.DB;
  const shopD1 = (await isShopEnabled(ctx.locals)) ? d1 : undefined;
  const [articles, products] = await Promise.all([
    safe(
      async () =>
        (
          await ctx.locals.content.listArticles({
            status: "published",
            onlyPublished: true,
            locale: ctx.locale,
            page: 1,
            limit: 1,
          })
        ).total ?? 0,
      0,
    ),
    shopD1 ? safe(() => countProducts(shopD1, ctx.locale), 0) : 0,
  ]);
  return Math.max(
    1,
    Math.ceil(articles / PAGE_SIZE),
    Math.ceil(products / PAGE_SIZE),
  );
}

function productEntries(
  ctx: BuildContext,
  items: SitemapItem[],
): SitemapEntry[] {
  return items.map((p) => ({
    path: `/${ctx.locale}/products/${p.slug}`,
    lastmod: p.updatedAt,
    alternates: alternatesFor(
      ctx.locales,
      p.locales,
      (l) => `/${l}/products/${p.slug}`,
    ),
    images: mediaPath(p.imageId),
  }));
}

/**
 * Entries for page `page`, or null when that page does not exist (the
 * route answers 404).
 */
export async function buildLocaleSitemap(
  ctx: BuildContext,
  page: number,
): Promise<SitemapEntry[] | null> {
  const { locale, locales } = ctx;
  const d1 = ctx.platform?.env?.DB;
  // Shop plugin off: no product or collection queries at all.
  const shopD1 = (await isShopEnabled(ctx.locals)) ? d1 : undefined;
  const now = new Date().toISOString();

  const [articles, products] = await Promise.all([
    articlePage(ctx, page),
    shopD1
      ? safe(
          () =>
            listProducts(shopD1, locale, {
              limit: PAGE_SIZE,
              offset: (page - 1) * PAGE_SIZE,
            }),
          [],
        )
      : Promise.resolve([] as SitemapItem[]),
  ]);

  const articleEntries: SitemapEntry[] = articles.items.map((a) => ({
    path: `/${locale}/blog/${a.slug}`,
    lastmod: a.updatedAt,
    alternates: alternatesFor(
      locales,
      Object.keys(a.localizations).filter((l) => a.localizations[l as Locale]),
      (l) => `/${l}/blog/${a.slug}`,
    ),
    images: mediaPath(a.coverMediaId),
  }));

  if (page > 1) {
    if (articleEntries.length === 0 && products.length === 0) return null;
    return [...productEntries(ctx, products), ...articleEntries];
  }

  const emptyLatest: Latest = {
    articles: null,
    pages: null,
    products: null,
    collections: null,
  };
  const [pages, collections, taxonomy, latestAll] = await Promise.all([
    ctx.locals.content.listPages({ status: "published", onlyPublished: true }),
    shopD1
      ? safe(() => listCollections(shopD1, locale), [])
      : Promise.resolve([] as SitemapItem[]),
    d1
      ? safe(() => listTaxonomy(d1, locale, now), { categories: [], tags: [] })
      : Promise.resolve({ categories: [], tags: [] }),
    d1
      ? safe(() => latestUpdates(d1, locale, now), emptyLatest)
      : Promise.resolve(emptyLatest),
  ]);

  const latest: Latest = shopD1
    ? latestAll
    : { ...latestAll, products: null, collections: null };

  // Without D1 (tests, a misconfigured binding) fall back to what this
  // page itself lists. Never "now": a lastmod that changes on every fetch
  // teaches crawlers to ignore it.
  const blogLastmod =
    latest.articles ?? maxIso(articles.items.map((a) => a.updatedAt));
  const productsLastmod =
    latest.products ?? maxIso(products.map((p) => p.updatedAt));
  const collectionsLastmod =
    latest.collections ?? maxIso(collections.map((c) => c.updatedAt));
  const homeLastmod = maxIso([
    blogLastmod,
    latest.pages,
    productsLastmod,
    collectionsLastmod,
  ]);
  const everyLocale = (path: string) =>
    locales.map((l) => ({ locale: l, path: `/${l}${path}` }));

  const staticEntries: SitemapEntry[] = [
    { path: `/${locale}`, lastmod: homeLastmod, alternates: everyLocale("") },
    {
      path: `/${locale}/blog`,
      lastmod: blogLastmod,
      alternates: everyLocale("/blog"),
    },
  ];
  if (products.length > 0) {
    staticEntries.push({
      path: `/${locale}/products`,
      lastmod: productsLastmod,
      alternates: everyLocale("/products"),
    });
  }
  if (collections.length > 0) {
    staticEntries.push({
      path: `/${locale}/collections`,
      lastmod: collectionsLastmod,
      alternates: everyLocale("/collections"),
    });
  }

  const pageEntries: SitemapEntry[] = pages
    .filter((p) => p.localizations[locale])
    .map((p) => ({
      path: `/${locale}/${p.slug}`,
      lastmod: p.updatedAt,
      alternates: alternatesFor(
        locales,
        Object.keys(p.localizations).filter(
          (l) => p.localizations[l as Locale],
        ),
        (l) => `/${l}/${p.slug}`,
      ),
    }));

  const collectionEntries: SitemapEntry[] = collections.map((c) => ({
    path: `/${locale}/collections/${c.slug}`,
    lastmod: c.updatedAt,
    alternates: alternatesFor(
      locales,
      c.locales,
      (l) => `/${l}/collections/${c.slug}`,
    ),
    images: mediaPath(c.imageId),
  }));

  // Blog filter views are real, self-canonical pages (`?category=`,
  // `?tag=`), listed only when they have live articles in this locale.
  const taxonomyEntries: SitemapEntry[] = [
    ...taxonomy.categories.map((c) => ({
      path: `/${locale}/blog?category=${encodeURIComponent(c.slug)}`,
      lastmod: c.lastmod,
    })),
    ...taxonomy.tags.map((t) => ({
      path: `/${locale}/blog?tag=${encodeURIComponent(t.slug)}`,
      lastmod: t.lastmod,
    })),
  ];

  // Deployment-registered URLs (setSitemapSource). [] when none/failed.
  const deploymentEntries: SitemapEntry[] = (
    await runSitemapSource({
      locale,
      origin: ctx.origin,
      platform: ctx.platform,
      locals: ctx.locals,
    })
  ).map((e) => ({
    ...e,
    alternates: Object.entries(e.alternates ?? {})
      .filter(
        ([l, p]) => locales.includes(l as Locale) && typeof p === "string" && p,
      )
      .map(([l, p]) => ({ locale: l, path: p as string })),
  }));

  return [
    ...staticEntries,
    ...pageEntries,
    ...collectionEntries,
    ...taxonomyEntries,
    ...productEntries(ctx, products),
    ...articleEntries,
    ...deploymentEntries,
  ];
}
