/**
 * Sitemap / IndexNow data queries against D1.
 *
 * Plain SQL on purpose: these are narrow read-only projections (slug,
 * updated_at, image id, localized locales) and must stay light on a large
 * catalogue, so they never hydrate bodies or variants.
 *
 * "Live" content means what a visitor can open:
 *   - articles and pages: status `published` and `published_at` unset or
 *     in the past (scheduled publishing);
 *   - products and collections: status `active`.
 *
 * Every per-locale list only includes items that HAVE a localization in
 * that locale. A Thai URL that falls back to English copy is a duplicate
 * in Google's eyes, so it is neither listed nor offered as an alternate.
 */

/** D1 allows at most 100 bound parameters per statement. */
const CHUNK = 90;

type Row = Record<string, unknown>;

async function all<T = Row>(
  d1: D1Database,
  sql: string,
  ...params: unknown[]
): Promise<T[]> {
  const res = await d1
    .prepare(sql)
    .bind(...params)
    .all<T>();
  return (res.results ?? []) as T[];
}

/** locale lists per id, fetched in chunks to stay under D1's bind limit. */
async function localesById(
  d1: D1Database,
  table: string,
  idColumn: string,
  ids: string[],
): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  for (let i = 0; i < ids.length; i += CHUNK) {
    const chunk = ids.slice(i, i + CHUNK);
    const rows = await all<{ id: string; locale: string }>(
      d1,
      `SELECT ${idColumn} AS id, locale FROM ${table}
        WHERE ${idColumn} IN (${chunk.map(() => "?").join(",")})`,
      ...chunk,
    );
    for (const r of rows) {
      const list = out.get(r.id) ?? [];
      list.push(r.locale);
      out.set(r.id, list);
    }
  }
  return out;
}

export type SitemapItem = {
  slug: string;
  updatedAt: string;
  imageId: string | null;
  /** Locales this item has content in (always includes the queried one). */
  locales: string[];
};

const LIVE_ARTICLE = `a.status = 'published' AND (a.published_at IS NULL OR a.published_at <= ?)`;
const LIVE_PAGE = `p.status = 'published' AND (p.published_at IS NULL OR p.published_at <= ?)`;

// ─── Shop ─────────────────────────────────────────────────

const PRODUCT_WHERE = `p.status = 'active' AND EXISTS (
  SELECT 1 FROM shop_product_localizations l WHERE l.product_id = p.id AND l.locale = ?)`;

export async function countProducts(
  d1: D1Database,
  locale: string,
): Promise<number> {
  const rows = await all<{ n: number }>(
    d1,
    `SELECT count(*) AS n FROM shop_products p WHERE ${PRODUCT_WHERE}`,
    locale,
  );
  return Number(rows[0]?.n ?? 0);
}

export async function listProducts(
  d1: D1Database,
  locale: string,
  opts: { limit: number; offset: number },
): Promise<SitemapItem[]> {
  const rows = await all<{
    id: string;
    slug: string;
    updated_at: string;
    featured_media_id: string | null;
  }>(
    d1,
    `SELECT p.id, p.slug, p.updated_at, p.featured_media_id FROM shop_products p
      WHERE ${PRODUCT_WHERE}
      ORDER BY p.updated_at DESC, p.id
      LIMIT ? OFFSET ?`,
    locale,
    opts.limit,
    opts.offset,
  );
  const locs = await localesById(
    d1,
    "shop_product_localizations",
    "product_id",
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    slug: r.slug,
    updatedAt: r.updated_at,
    imageId: r.featured_media_id,
    locales: locs.get(r.id) ?? [locale],
  }));
}

export async function listCollections(
  d1: D1Database,
  locale: string,
): Promise<SitemapItem[]> {
  const rows = await all<{
    id: string;
    slug: string;
    updated_at: string;
    featured_media_id: string | null;
  }>(
    d1,
    `SELECT c.id, c.slug, c.updated_at, c.featured_media_id FROM shop_collections c
      WHERE c.status = 'active' AND EXISTS (
        SELECT 1 FROM shop_collection_localizations l
         WHERE l.collection_id = c.id AND l.locale = ?)
      ORDER BY c.updated_at DESC, c.id
      LIMIT 2000`,
    locale,
  );
  const locs = await localesById(
    d1,
    "shop_collection_localizations",
    "collection_id",
    rows.map((r) => r.id),
  );
  return rows.map((r) => ({
    slug: r.slug,
    updatedAt: r.updated_at,
    imageId: r.featured_media_id,
    locales: locs.get(r.id) ?? [locale],
  }));
}

// ─── Blog taxonomy ────────────────────────────────────────

export type TaxonomyItem = { slug: string; lastmod: string };

/**
 * Categories and tags that have at least one live article in `locale`,
 * with the newest such article's `updated_at` as lastmod. Empty filter
 * pages are thin content and are left out.
 */
export async function listTaxonomy(
  d1: D1Database,
  locale: string,
  now: string,
): Promise<{ categories: TaxonomyItem[]; tags: TaxonomyItem[] }> {
  const localized = `a.id IN (SELECT article_id FROM article_localizations WHERE locale = ?)`;
  const [categories, tags] = await Promise.all([
    all<{ slug: string; lastmod: string }>(
      d1,
      `SELECT c.slug, max(a.updated_at) AS lastmod
         FROM categories c JOIN articles a ON a.category_id = c.id
        WHERE ${LIVE_ARTICLE} AND ${localized}
        GROUP BY c.slug ORDER BY c.slug LIMIT 2000`,
      now,
      locale,
    ),
    all<{ slug: string; lastmod: string }>(
      d1,
      `SELECT t.slug, max(a.updated_at) AS lastmod
         FROM tags t
         JOIN article_tags at ON at.tag_id = t.id
         JOIN articles a ON a.id = at.article_id
        WHERE ${LIVE_ARTICLE} AND ${localized}
        GROUP BY t.slug ORDER BY t.slug LIMIT 2000`,
      now,
      locale,
    ),
  ]);
  return { categories, tags };
}

// ─── Freshness ────────────────────────────────────────────

export type Latest = {
  articles: string | null;
  pages: string | null;
  products: string | null;
  collections: string | null;
};

/**
 * Newest `updated_at` per content type in `locale`: the real lastmod of
 * the home page and the index pages (instead of "now" on every fetch,
 * which teaches crawlers to ignore lastmod). Shop tables may be absent.
 */
export async function latestUpdates(
  d1: D1Database,
  locale: string,
  now: string,
): Promise<Latest> {
  const one = async (sql: string, ...params: unknown[]) => {
    try {
      const rows = await all<{ m: string | null }>(d1, sql, ...params);
      return rows[0]?.m ?? null;
    } catch {
      return null;
    }
  };
  const [articles, pages, products, collections] = await Promise.all([
    one(
      `SELECT max(a.updated_at) AS m FROM articles a WHERE ${LIVE_ARTICLE}
         AND a.id IN (SELECT article_id FROM article_localizations WHERE locale = ?)`,
      now,
      locale,
    ),
    one(
      `SELECT max(p.updated_at) AS m FROM pages p WHERE ${LIVE_PAGE}
         AND p.id IN (SELECT page_id FROM page_localizations WHERE locale = ?)`,
      now,
      locale,
    ),
    one(
      `SELECT max(p.updated_at) AS m FROM shop_products p WHERE ${PRODUCT_WHERE}`,
      locale,
    ),
    one(
      `SELECT max(c.updated_at) AS m FROM shop_collections c WHERE c.status = 'active'
         AND c.id IN (SELECT collection_id FROM shop_collection_localizations WHERE locale = ?)`,
      locale,
    ),
  ]);
  return { articles, pages, products, collections };
}

// ─── Changes (IndexNow) ───────────────────────────────────

/**
 * Site-relative URLs of live content changed after `since`, one per
 * localized locale, capped at `limit`. Feeds the IndexNow sweep.
 *
 * A scheduled article or page goes live when its `published_at` passes,
 * long after its last save, so `published_at > since` counts as a change
 * too (LIVE_* already requires it to be in the past).
 */
export async function changedPaths(
  d1: D1Database,
  opts: {
    since: string;
    now: string;
    locales: readonly string[];
    limit: number;
    /** Include products and collections (default true). False while the shop plugin is off. */
    shop?: boolean;
  },
): Promise<string[]> {
  const { since, now, limit } = opts;
  const allowed = new Set(opts.locales);
  const out: string[] = [];
  const push = (locale: string, path: string) => {
    if (allowed.has(locale) && out.length < limit)
      out.push(`/${locale}${path}`);
  };

  const articles = await all<{ slug: string; locale: string }>(
    d1,
    `SELECT a.slug, l.locale FROM articles a
       JOIN article_localizations l ON l.article_id = a.id
      WHERE ${LIVE_ARTICLE} AND (a.updated_at > ? OR a.published_at > ?)
      ORDER BY a.updated_at DESC LIMIT ?`,
    now,
    since,
    since,
    limit,
  );
  for (const r of articles) push(r.locale, `/blog/${r.slug}`);

  const pages = await all<{ slug: string; locale: string }>(
    d1,
    `SELECT p.slug, l.locale FROM pages p
       JOIN page_localizations l ON l.page_id = p.id
      WHERE ${LIVE_PAGE} AND (p.updated_at > ? OR p.published_at > ?)
      ORDER BY p.updated_at DESC LIMIT ?`,
    now,
    since,
    since,
    limit,
  );
  for (const r of pages) push(r.locale, `/${r.slug}`);

  if (opts.shop === false) return out;
  try {
    const products = await all<{ slug: string; locale: string }>(
      d1,
      `SELECT p.slug, l.locale FROM shop_products p
         JOIN shop_product_localizations l ON l.product_id = p.id
        WHERE p.status = 'active' AND p.updated_at > ?
        ORDER BY p.updated_at DESC LIMIT ?`,
      since,
      limit,
    );
    for (const r of products) push(r.locale, `/products/${r.slug}`);
    const collections = await all<{ slug: string; locale: string }>(
      d1,
      `SELECT c.slug, l.locale FROM shop_collections c
         JOIN shop_collection_localizations l ON l.collection_id = c.id
        WHERE c.status = 'active' AND c.updated_at > ?
        ORDER BY c.updated_at DESC LIMIT ?`,
      since,
      limit,
    );
    for (const r of collections) push(r.locale, `/collections/${r.slug}`);
  } catch {
    // Shop tables absent: content URLs only.
  }
  return out;
}
