/**
 * What the default home page shows below the hero (v5.1 SF-07): a few
 * collections, the newest products and the latest articles. Before this
 * a seeded shop's home page was a heading and two buttons.
 *
 * Every part is best-effort: a failed read yields an empty list and the
 * section is simply not rendered. Shop sections appear only while the
 * shop plugin is switched on.
 */
import { isPluginEnabled } from "$lib/plugins/optional";
import {
  loadActiveCollections,
  loadBrowseProducts,
  type BrowseCollection,
} from "$lib/server/shop/browse";
import { sortProducts, type BrowseProduct } from "$lib/components/shop/browse";
import type {
  ContentProvider,
  Locale,
  SiteSettings,
} from "$lib/server/content/types";

export type HomeFeatured = {
  collections: Array<{
    slug: string;
    title: string;
    featuredMediaId: string | null;
    productCount: number;
  }>;
  products: BrowseProduct[];
  articles: Array<{
    slug: string;
    title: string;
    excerpt: string;
    coverMediaId: string | null;
    publishedAt: string | null;
  }>;
};

export const HOME_LIMITS = {
  collections: 4,
  products: 8,
  articles: 3,
} as const;

/** Same key and TTL as the /products index, so the two share one read. */
const CATALOG_CACHE_KEY = "shop:browse:catalog:v1";
const CATALOG_TTL_SECONDS = 60;

type CatalogPayload = {
  products: BrowseProduct[];
  collections: BrowseCollection[];
};

async function loadCatalog(env: {
  DB: D1Database;
  CONTENT_CACHE?: KVNamespace;
}): Promise<CatalogPayload> {
  try {
    const hit = await env.CONTENT_CACHE?.get<CatalogPayload>(
      CATALOG_CACHE_KEY,
      "json",
    );
    if (hit) return hit;
  } catch {
    /* a cache read never breaks a render */
  }
  const [products, collections] = await Promise.all([
    loadBrowseProducts(env.DB),
    loadActiveCollections(env.DB),
  ]);
  const catalog = { products, collections };
  try {
    await env.CONTENT_CACHE?.put(CATALOG_CACHE_KEY, JSON.stringify(catalog), {
      expirationTtl: CATALOG_TTL_SECONDS,
    });
  } catch {
    /* best-effort */
  }
  return catalog;
}

/** Pure: pick and localize what the home page shows. Exported for tests. */
export function pickHomeFeatured(
  catalog: CatalogPayload | null,
  articles: Array<{
    slug: string;
    coverMediaId: string | null;
    publishedAt: string | null;
    localizations: Partial<Record<string, { title: string; excerpt: string }>>;
  }>,
  locale: string,
): HomeFeatured {
  const collections = (catalog?.collections ?? [])
    .filter((c) => c.productCount > 0)
    .slice(0, HOME_LIMITS.collections)
    .map((c) => ({
      slug: c.slug,
      title: c.titles[locale] ?? c.titles.en ?? c.slug,
      featuredMediaId: c.featuredMediaId,
      productCount: c.productCount,
    }));
  const products = sortProducts(catalog?.products ?? [], "newest").slice(
    0,
    HOME_LIMITS.products,
  );
  return {
    collections,
    products,
    articles: articles.slice(0, HOME_LIMITS.articles).flatMap((a) => {
      const loc = a.localizations[locale] ?? a.localizations.en;
      if (!loc?.title) return [];
      return [
        {
          slug: a.slug,
          title: loc.title,
          excerpt: loc.excerpt ?? "",
          coverMediaId: a.coverMediaId,
          publishedAt: a.publishedAt,
        },
      ];
    }),
  };
}

export async function loadHomeFeatured(input: {
  env: { DB: D1Database; CONTENT_CACHE?: KVNamespace } | undefined;
  content: Pick<ContentProvider, "listArticles">;
  settings: Pick<SiteSettings, "enabledPlugins"> | null;
  locale: Locale;
}): Promise<HomeFeatured> {
  const shopOn = isPluginEnabled("shop", input.settings?.enabledPlugins ?? []);
  const [catalog, articles] = await Promise.all([
    shopOn && input.env
      ? loadCatalog(input.env).catch(() => null)
      : Promise.resolve(null),
    Promise.resolve()
      .then(() =>
        input.content.listArticles({
          status: "published",
          onlyPublished: true,
          locale: input.locale,
          page: 1,
          limit: HOME_LIMITS.articles,
        }),
      )
      .then((r) => r?.items ?? [])
      .catch(() => []),
  ]);
  return pickHomeFeatured(catalog, articles, input.locale);
}
