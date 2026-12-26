/**
 * Article ↔ product federation service.
 *
 * The differentiator for Khao Pad vs Shopify Metaobjects: articles
 * and products are in the same D1 database, so cross-references are
 * plain JOINs — no runtime Metaobject resolution dance, no headless-
 * CMS + Shopify duct tape.
 *
 * Public API:
 *   - listRefsForArticle(articleId): "which products does this article link?"
 *   - listArticlesForProduct(productId): "which articles feature this product?"
 *   - setRefs(articleId, refs): replace all refs for one article atomically
 *   - extractEmbeds(markdown): parse :::product{slug=classic-tee} inline
 *     embeds and return the slugs
 *   - hydrateProductEmbeds(d1, slugs): batch-resolve slugs to product
 *     summaries for rendering
 *
 * The `refKind='mentioned'` refs are auto-created when a product embed
 * is used in the article body — so editors don't have to double-enter
 * refs that already appear inline. Editors can override via the
 * article editor's "Related products" panel.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray, asc } from "drizzle-orm";
import {
  shopArticleProductRefs,
  type ShopArticleProductRef,
} from "./schema-federation";
import {
  shopInventoryItems,
  shopInventoryLevels,
  shopProducts,
  shopProductLocalizations,
  shopProductVariants,
} from "./schema";
import type { Satang } from "./money";

export type ProductSummary = {
  id: string;
  slug: string;
  title: string;
  priceFromSatang: Satang | null;
  vendor: string | null;
  featuredMediaId: string | null;
  inStock: boolean;
};

export type ArticleProductRef = ShopArticleProductRef & {
  product: ProductSummary | null;
};

export type ProductArticleRef = {
  articleId: string;
  refKind: "featured" | "mentioned" | "promoted";
  position: number;
  createdAt: string;
};

export type SetRefInput = {
  productId: string;
  refKind?: "featured" | "mentioned" | "promoted";
  position?: number;
};

/**
 * Load all refs an article declares — hydrated with the product
 * summary needed to render cards on the article page. Refs whose
 * product row is missing (or archived) are dropped, matching the
 * public-visibility contract.
 */
export async function listRefsForArticle(
  d1: D1Database,
  articleId: string,
): Promise<ArticleProductRef[]> {
  const db = drizzle(d1);
  const refs = await db
    .select()
    .from(shopArticleProductRefs)
    .where(eq(shopArticleProductRefs.articleId, articleId))
    .orderBy(asc(shopArticleProductRefs.position))
    .all();
  if (refs.length === 0) return [];

  const productIds = Array.from(new Set(refs.map((r) => r.productId)));
  const summaries = await hydrateProductSummaries(d1, productIds);
  const byId = new Map(summaries.map((s) => [s.id, s]));

  return refs
    .map((r) => ({
      ...r,
      product: byId.get(r.productId) ?? null,
    }))
    .filter((r) => r.product != null);
}

export async function listArticlesForProduct(
  d1: D1Database,
  productId: string,
): Promise<ProductArticleRef[]> {
  const db = drizzle(d1);
  const rows = await db
    .select()
    .from(shopArticleProductRefs)
    .where(eq(shopArticleProductRefs.productId, productId))
    .orderBy(asc(shopArticleProductRefs.position))
    .all();
  return rows.map((r) => ({
    articleId: r.articleId,
    refKind: r.refKind,
    position: r.position,
    createdAt: r.createdAt,
  }));
}

/**
 * Replace all refs for one article.
 *
 * The editor posts the checked boxes in catalogue order, not in the
 * order the refs were stored, and a plain delete-all + re-insert turned
 * an untouched save into a rewrite: every created_at reset and the
 * storefront order could change. So this merges instead:
 *
 *   - refs that already exist keep their stored order, created_at and
 *     created_by;
 *   - new refs are appended after them, in submitted order;
 *   - refs that are no longer submitted are removed;
 *   - when the result equals what is stored, nothing is written.
 *
 * A caller that passes an explicit `position` gets exactly that order
 * (submitted order wins), still keeping created_at/created_by.
 *
 * Composite PK (article, product, kind) means a product can appear once
 * per kind. The write uses D1's `batch()` so the DELETE + INSERT run as
 * one atomic unit; a failure between them can't leave the article with
 * an empty ref set.
 */
export async function setRefs(
  d1: D1Database,
  input: {
    articleId: string;
    refs: SetRefInput[];
    createdBy?: string | null;
  },
): Promise<{ changed: boolean }> {
  const stored = (
    await d1
      .prepare(
        `SELECT product_id, ref_kind, position, created_at, created_by
           FROM shop_article_product_refs
          WHERE article_id = ?1
          ORDER BY position ASC, created_at ASC`,
      )
      .bind(input.articleId)
      .all<StoredRefRow>()
  ).results;
  const planned = planRefs(stored, input.refs, input.createdBy ?? null);
  if (!planned.changed) return { changed: false };

  const statements: D1PreparedStatement[] = [
    d1
      .prepare(`DELETE FROM shop_article_product_refs WHERE article_id = ?1`)
      .bind(input.articleId),
  ];
  for (const r of planned.rows) {
    statements.push(
      d1
        .prepare(
          `INSERT INTO shop_article_product_refs
             (article_id, product_id, ref_kind, position, created_at, created_by)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
        )
        .bind(
          input.articleId,
          r.product_id,
          r.ref_kind,
          r.position,
          r.created_at,
          r.created_by,
        ),
    );
  }
  await d1.batch(statements);
  return { changed: true };
}

export type StoredRefRow = {
  product_id: string;
  ref_kind: string;
  position: number;
  created_at: string;
  created_by: string | null;
};

/**
 * Pure planner behind `setRefs`: the rows to store, and whether they
 * differ from what is stored. Exported for tests.
 */
export function planRefs(
  stored: StoredRefRow[],
  refs: SetRefInput[],
  createdBy: string | null,
  now: string = new Date().toISOString(),
): { changed: boolean; rows: StoredRefRow[] } {
  const key = (productId: string, kind: string) => `${productId}\u0000${kind}`;
  const storedByKey = new Map(
    stored.map((r) => [key(r.product_id, r.ref_kind), r]),
  );
  // Dedupe the submission (the PK would reject a duplicate anyway).
  const seen = new Set<string>();
  const wanted: Array<{
    k: string;
    productId: string;
    kind: string;
    position?: number;
  }> = [];
  for (const r of refs) {
    const kind = r.refKind ?? "mentioned";
    const k = key(r.productId, kind);
    if (seen.has(k)) continue;
    seen.add(k);
    wanted.push({ k, productId: r.productId, kind, position: r.position });
  }

  const explicitOrder = wanted.some((w) => w.position !== undefined);
  let ordered: typeof wanted;
  if (explicitOrder) {
    ordered = wanted
      .map((w, i) => ({ w, i }))
      .sort(
        (a, b) => (a.w.position ?? a.i) - (b.w.position ?? b.i) || a.i - b.i,
      )
      .map((x) => x.w);
  } else {
    const kept = stored
      .map((r) => key(r.product_id, r.ref_kind))
      .filter((k) => seen.has(k));
    const keptSet = new Set(kept);
    const byKey = new Map(wanted.map((w) => [w.k, w]));
    ordered = [
      ...kept.map((k) => byKey.get(k)!),
      ...wanted.filter((w) => !keptSet.has(w.k)),
    ];
  }

  const rows: StoredRefRow[] = ordered.map((w, index) => {
    const prev = storedByKey.get(w.k);
    return {
      product_id: w.productId,
      ref_kind: w.kind,
      position: w.position ?? index,
      created_at: prev?.created_at ?? now,
      created_by: prev ? prev.created_by : createdBy,
    };
  });

  const sameSet =
    rows.length === stored.length &&
    rows.every((r) => storedByKey.has(key(r.product_id, r.ref_kind)));
  const sameOrder =
    sameSet &&
    rows.every(
      (r, i) =>
        key(r.product_id, r.ref_kind) ===
        key(stored[i].product_id, stored[i].ref_kind),
    );
  const samePositions =
    sameOrder &&
    (explicitOrder
      ? rows.every((r, i) => r.position === stored[i].position)
      : true);
  if (sameOrder && samePositions) {
    return { changed: false, rows: stored };
  }
  return { changed: true, rows };
}

/**
 * Add a single ref (idempotent — upsert semantics on the composite
 * PK). Used by the auto-embed hook when :::product markdown is
 * detected in an article body.
 */
export async function addRefIfMissing(
  d1: D1Database,
  input: {
    articleId: string;
    productId: string;
    refKind?: "featured" | "mentioned" | "promoted";
    createdBy?: string | null;
  },
): Promise<void> {
  const db = drizzle(d1);
  const kind = input.refKind ?? "mentioned";
  const existing = await db
    .select()
    .from(shopArticleProductRefs)
    .where(
      and(
        eq(shopArticleProductRefs.articleId, input.articleId),
        eq(shopArticleProductRefs.productId, input.productId),
        eq(shopArticleProductRefs.refKind, kind),
      ),
    )
    .limit(1)
    .get();
  if (existing) return;
  await db.insert(shopArticleProductRefs).values({
    articleId: input.articleId,
    productId: input.productId,
    refKind: kind,
    position: 999, // auto-embeds sort last unless an editor reorders
    createdAt: new Date().toISOString(),
    createdBy: input.createdBy ?? null,
  });
}

// ─── Markdown embed parser ──────────────────────────────────

const EMBED_PATTERN = /^:::product\{slug=([a-z0-9-]+)\}\s*$/gm;

/**
 * Extract product slugs from :::product{slug=classic-tee} embeds in
 * a markdown body. Called at save time to auto-populate refs and at
 * render time to hydrate the inline cards.
 *
 * Only matches the exact one-line syntax to keep the parser boring +
 * deterministic. Editors who want a card in the middle of a paragraph
 * should use the "Featured product" field on the article, not the
 * embed.
 */
export function extractEmbeds(markdown: string | null | undefined): string[] {
  if (!markdown) return [];
  const slugs = new Set<string>();
  for (const match of markdown.matchAll(EMBED_PATTERN)) {
    if (match[1]) slugs.add(match[1]);
  }
  return Array.from(slugs);
}

/**
 * Render :::product embeds → placeholder HTML the article template
 * can replace with a live product card. Approach: leave a
 * `<div data-shop-embed="classic-tee">` in the output so the client-
 * side hydration picks it up. Server-side rendering can also
 * pre-render the card by looking up the product summary.
 *
 * For simplicity, v3.4 replaces the embed with an inline `<a>` link;
 * v3.5 upgrades to a richer card component.
 */
export function replaceEmbedsWithPlaceholders(
  markdown: string,
  productsBySlug: Map<string, ProductSummary>,
  locale: string = "en",
): string {
  // Validate locale to a two-letter ASCII prefix — keeps the URL
  // path segment safe from injection via a hostile locale value
  // (caller should already have validated, but belt + braces).
  const safeLocale = /^[a-z]{2}$/.test(locale) ? locale : "en";
  return markdown.replace(EMBED_PATTERN, (_match, slug: string) => {
    const product = productsBySlug.get(slug);
    if (!product) {
      // Missing product — leave a warning comment for admin's
      // preview, but drop the empty embed from the public output.
      return `<!-- shop embed: product ${slug} not found -->`;
    }
    // Minimal card as HTML — matches the site's existing prose style.
    // Real component upgrade lands in v3.5.
    const priceLabel = product.priceFromSatang
      ? `<span class="text-sm text-muted-foreground">From ฿${(product.priceFromSatang / 100).toFixed(2)}</span>`
      : "";
    return `<a href="/${safeLocale}/products/${product.slug}" class="not-prose block rounded-lg border border-border p-4 my-4 hover:bg-muted transition-colors"><div class="font-semibold">${escapeHtml(product.title)}</div>${priceLabel}</a>`;
  });
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// ─── Batch product summary hydration ────────────────────────

/**
 * Fetch product summaries for a set of ids. Batched — one round-trip
 * for products, one for localizations (English), one for variants
 * (min price + stock rollup).
 */
async function hydrateProductSummaries(
  d1: D1Database,
  productIds: string[],
): Promise<ProductSummary[]> {
  if (productIds.length === 0) return [];
  const db = drizzle(d1);

  const [products, locs, variants] = await Promise.all([
    db
      .select()
      .from(shopProducts)
      .where(
        and(
          inArray(shopProducts.id, productIds),
          eq(shopProducts.status, "active"),
        ),
      )
      .all(),
    db
      .select()
      .from(shopProductLocalizations)
      .where(
        and(
          inArray(shopProductLocalizations.productId, productIds),
          eq(shopProductLocalizations.locale, "en"),
        ),
      )
      .all(),
    db
      .select()
      .from(shopProductVariants)
      .where(
        and(
          inArray(shopProductVariants.productId, productIds),
          eq(shopProductVariants.status, "active"),
        ),
      )
      .all(),
  ]);

  const titleByProduct = new Map(locs.map((l) => [l.productId, l.title]));
  const variantsByProduct = new Map<string, typeof variants>();
  for (const v of variants) {
    const arr = variantsByProduct.get(v.productId) ?? [];
    arr.push(v);
    variantsByProduct.set(v.productId, arr);
  }

  // Real in-stock computation: join inventory items+levels. Fixed
  // post-merge from a stale "prodVariants.length > 0" placeholder
  // that was silently always-true. Now returns actual stock status.
  const variantIds = variants.map((v) => v.id);
  const invItems = variantIds.length
    ? await db
        .select()
        .from(shopInventoryItems)
        .where(inArray(shopInventoryItems.variantId, variantIds))
        .all()
    : [];
  const itemByVariant = new Map(invItems.map((i) => [i.variantId, i]));
  const itemIds = invItems.map((i) => i.id);
  const levels = itemIds.length
    ? await db
        .select()
        .from(shopInventoryLevels)
        .where(inArray(shopInventoryLevels.itemId, itemIds))
        .all()
    : [];
  const levelByItem = new Map(levels.map((l) => [l.itemId, l]));

  return products.map((p) => {
    const prodVariants = variantsByProduct.get(p.id) ?? [];
    const priceFromSatang = prodVariants.length
      ? (Math.min(...prodVariants.map((v) => v.priceSatang)) as Satang)
      : null;
    // Real in-stock: any variant with untracked inventory OR
    // available (onHand - reserved) > 0.
    const inStock = prodVariants.some((v) => {
      const item = itemByVariant.get(v.id);
      if (!item) return false;
      if (!item.tracked) return true;
      const level = levelByItem.get(item.id);
      if (!level) return false;
      return level.onHand - level.reserved > 0;
    });
    return {
      id: p.id,
      slug: p.slug,
      title: titleByProduct.get(p.id) ?? p.slug,
      priceFromSatang,
      vendor: p.vendor,
      featuredMediaId: p.featuredMediaId,
      inStock,
    };
  });
}

/**
 * Batch-fetch product summaries by SLUG (rather than id) — the shape
 * needed by the markdown embed renderer, which only knows slugs.
 */
export async function hydrateProductEmbeds(
  d1: D1Database,
  slugs: string[],
): Promise<Map<string, ProductSummary>> {
  if (slugs.length === 0) return new Map();
  const db = drizzle(d1);
  const products = await db
    .select({ id: shopProducts.id })
    .from(shopProducts)
    .where(
      and(inArray(shopProducts.slug, slugs), eq(shopProducts.status, "active")),
    )
    .all();
  const summaries = await hydrateProductSummaries(
    d1,
    products.map((p) => p.id),
  );
  return new Map(summaries.map((s) => [s.slug, s]));
}
