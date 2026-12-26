/**
 * The admin products index (IndexTable v2) and the product editor's
 * collection membership writes.
 *
 * The catalogue is small next to orders (hundreds of products, not
 * hundreds of thousands), so the index loads one summary row per
 * product in a handful of whole-table reads and filters, sorts and pages
 * in memory. Whole-table reads also sidestep D1's 100-bind-parameter cap
 * that an `IN (…)` over every product id would hit.
 *
 * Read-only presentation code apart from the two membership helpers at
 * the end: no price or stock logic lives here. Every filter value is
 * checked against a whitelist (or compared as a plain string in memory)
 * and never reaches SQL.
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import {
  shopCollectionLocalizations,
  shopCollectionProducts,
  shopCollections,
  shopInventoryItems,
  shopInventoryLevels,
  shopProductLocalizations,
  shopProductVariants,
  shopProducts,
} from "$plugins/shop/schema";

export const PRODUCT_STATUSES = ["active", "draft", "archived"] as const;
export type ProductStatus = (typeof PRODUCT_STATUSES)[number];
export const STOCK_FILTERS = ["in", "low", "out"] as const;
export const LANGUAGE_FILTERS = ["missing_th"] as const;

export const PRODUCT_PAGE_SIZE = 50;
/** available (on hand − reserved) at or below this is "low" (matches the dashboard). */
export const LOW_STOCK_THRESHOLD = 5;
/** Safety cap on the in-memory index. */
export const PRODUCT_INDEX_CAP = 5000;

export type ProductListQuery = {
  status: ProductStatus | null;
  stock: (typeof STOCK_FILTERS)[number] | null;
  lang: (typeof LANGUAGE_FILTERS)[number] | null;
  /** Collection id; compared in memory, never interpolated. */
  collection: string | null;
  vendor: string | null;
  type: string | null;
  q: string;
};

export type ProductListRow = {
  id: string;
  slug: string;
  status: ProductStatus;
  title: string;
  vendor: string | null;
  productType: string | null;
  isBundle: boolean;
  updatedAt: string;
  /** Featured image, else the first variant image; served at /api/media/<id>. */
  imageMediaId: string | null;
  variantCount: number;
  priceFromSatang: number | null;
  /** At least one active variant has tracked stock. */
  tracked: boolean;
  /** Sum of available over tracked variants. */
  available: number;
  /** Tracked variants with 1..LOW_STOCK_THRESHOLD available. */
  lowVariants: number;
  /** Something can be sold: an untracked variant, or a tracked one with stock. */
  inStock: boolean;
  hasThai: boolean;
  collectionIds: string[];
  /** Search haystack: titles in every locale, slug, vendor, SKUs. */
  search: string;
};

export type CollectionOption = {
  id: string;
  title: string;
  kind: "manual" | "smart";
};

/**
 * The title to show in the admin: the admin's own locale first, then
 * English, then whatever exists. A Thai admin sees Thai titles where
 * they exist instead of the English one every time.
 */
export function pickTitle<L extends { locale: string; title: string }>(
  locs: readonly L[],
  locale = "en",
): string | undefined {
  const own = locs.find((l) => l.locale === locale && l.title.trim());
  const en = locs.find((l) => l.locale === "en" && l.title.trim());
  return (own ?? en ?? locs.find((l) => l.title.trim()))?.title;
}

function pick<T extends readonly string[]>(
  list: T,
  raw: string | null,
): T[number] | null {
  return raw && (list as readonly string[]).includes(raw)
    ? (raw as T[number])
    : null;
}

function text(raw: string | null, max = 200): string | null {
  const v = raw?.trim().slice(0, max);
  return v ? v : null;
}

export function parseProductListQuery(
  params: URLSearchParams,
): ProductListQuery {
  return {
    status: pick(PRODUCT_STATUSES, params.get("status")),
    stock: pick(STOCK_FILTERS, params.get("stock")),
    lang: pick(LANGUAGE_FILTERS, params.get("lang")),
    collection: text(params.get("collection"), 64),
    vendor: text(params.get("vendor")),
    type: text(params.get("type")),
    q: params.get("q")?.trim().slice(0, 200) ?? "",
  };
}

/** Load one summary row per product (newest edit first). */
export async function loadProductIndex(
  db: DrizzleD1Database,
  locale = "en",
): Promise<ProductListRow[]> {
  const [products, locs, variants, items, levels, links] = await Promise.all([
    db
      .select()
      .from(shopProducts)
      .orderBy(desc(shopProducts.updatedAt))
      .limit(PRODUCT_INDEX_CAP)
      .all(),
    db
      .select({
        productId: shopProductLocalizations.productId,
        locale: shopProductLocalizations.locale,
        title: shopProductLocalizations.title,
      })
      .from(shopProductLocalizations)
      .all(),
    db
      .select({
        id: shopProductVariants.id,
        productId: shopProductVariants.productId,
        sku: shopProductVariants.sku,
        priceSatang: shopProductVariants.priceSatang,
        mediaId: shopProductVariants.mediaId,
        position: shopProductVariants.position,
      })
      .from(shopProductVariants)
      .where(eq(shopProductVariants.status, "active"))
      .all(),
    db
      .select({
        id: shopInventoryItems.id,
        variantId: shopInventoryItems.variantId,
        tracked: shopInventoryItems.tracked,
      })
      .from(shopInventoryItems)
      .all(),
    db
      .select({
        itemId: shopInventoryLevels.itemId,
        onHand: shopInventoryLevels.onHand,
        reserved: shopInventoryLevels.reserved,
      })
      .from(shopInventoryLevels)
      .where(eq(shopInventoryLevels.locationId, "default"))
      .all(),
    db
      .select({
        collectionId: shopCollectionProducts.collectionId,
        productId: shopCollectionProducts.productId,
      })
      .from(shopCollectionProducts)
      .all(),
  ]);
  return summariseProducts(
    { products, locs, variants, items, levels, links },
    locale,
  );
}

type SummaryInput = {
  products: Array<{
    id: string;
    slug: string;
    status: string;
    vendor: string | null;
    productType: string | null;
    isBundle: boolean;
    updatedAt: string;
    featuredMediaId: string | null;
  }>;
  locs: Array<{ productId: string; locale: string; title: string }>;
  variants: Array<{
    id: string;
    productId: string;
    sku: string | null;
    priceSatang: number;
    mediaId: string | null;
    position: number;
  }>;
  items: Array<{ id: string; variantId: string; tracked: boolean }>;
  levels: Array<{ itemId: string; onHand: number; reserved: number }>;
  links: Array<{ collectionId: string; productId: string }>;
};

function groupBy<T>(rows: T[], key: (row: T) => string): Map<string, T[]> {
  const out = new Map<string, T[]>();
  for (const row of rows) {
    const k = key(row);
    const list = out.get(k);
    if (list) list.push(row);
    else out.set(k, [row]);
  }
  return out;
}

/** Pure: joins the whole-table reads into index rows. */
export function summariseProducts(
  input: SummaryInput,
  locale = "en",
): ProductListRow[] {
  const locsBy = groupBy(input.locs, (l) => l.productId);
  const variantsBy = groupBy(input.variants, (v) => v.productId);
  const itemByVariant = new Map(input.items.map((i) => [i.variantId, i]));
  const levelByItem = new Map(input.levels.map((l) => [l.itemId, l]));
  const linksBy = groupBy(input.links, (l) => l.productId);

  return input.products.map((p) => {
    const locs = locsBy.get(p.id) ?? [];
    const th = locs.find((l) => l.locale === "th");
    const variants = [...(variantsBy.get(p.id) ?? [])].sort(
      (a, b) => a.position - b.position,
    );
    let tracked = false;
    let available = 0;
    let lowVariants = 0;
    let inStock = false;
    for (const v of variants) {
      const item = itemByVariant.get(v.id);
      // Bundles have no stock row of their own, and an untracked item
      // never runs out: both read as sellable, like listProducts().
      if (p.isBundle || !item || !item.tracked) {
        inStock = true;
        continue;
      }
      tracked = true;
      const level = levelByItem.get(item.id);
      const avail = level ? level.onHand - level.reserved : 0;
      available += Math.max(0, avail);
      if (avail > 0) inStock = true;
      if (avail > 0 && avail <= LOW_STOCK_THRESHOLD) lowVariants += 1;
    }
    const prices = variants.map((v) => v.priceSatang);
    const title = pickTitle(locs, locale) ?? p.slug;
    return {
      id: p.id,
      slug: p.slug,
      status: (PRODUCT_STATUSES as readonly string[]).includes(p.status)
        ? (p.status as ProductStatus)
        : "draft",
      title,
      vendor: p.vendor,
      productType: p.productType,
      isBundle: p.isBundle,
      updatedAt: p.updatedAt,
      imageMediaId:
        p.featuredMediaId ?? variants.find((v) => v.mediaId)?.mediaId ?? null,
      variantCount: variants.length,
      priceFromSatang: prices.length ? Math.min(...prices) : null,
      tracked,
      available,
      lowVariants,
      inStock,
      hasThai: Boolean(th?.title.trim()),
      collectionIds: (linksBy.get(p.id) ?? []).map((l) => l.collectionId),
      search: [
        ...locs.map((l) => l.title),
        p.slug,
        p.vendor ?? "",
        p.productType ?? "",
        ...variants.map((v) => v.sku ?? ""),
      ]
        .join(" ")
        .toLocaleLowerCase(),
    };
  });
}

/** Everything except the status tab, so tab counts can share it. */
function matchesFilters(row: ProductListRow, query: ProductListQuery): boolean {
  if (query.stock === "out" && row.inStock) return false;
  if (query.stock === "in" && !row.inStock) return false;
  if (query.stock === "low" && row.lowVariants === 0) return false;
  if (query.lang === "missing_th" && row.hasThai) return false;
  if (query.collection && !row.collectionIds.includes(query.collection))
    return false;
  if (query.vendor && row.vendor !== query.vendor) return false;
  if (query.type && row.productType !== query.type) return false;
  if (query.q) {
    const needles = query.q.toLocaleLowerCase().split(/\s+/).filter(Boolean);
    if (!needles.every((n) => row.search.includes(n))) return false;
  }
  return true;
}

export function filterProductRows(
  rows: ProductListRow[],
  query: ProductListQuery,
): ProductListRow[] {
  return rows.filter(
    (r) =>
      (!query.status || r.status === query.status) && matchesFilters(r, query),
  );
}

/** Tab counts. Built-in tabs are bare (no other filter), like Orders. */
export function productViewCounts(
  rows: ProductListRow[],
): Record<"all" | ProductStatus, number> {
  const counts = { all: rows.length, active: 0, draft: 0, archived: 0 };
  for (const r of rows) counts[r.status] += 1;
  return counts;
}

/** Distinct non-empty values, sorted, for the vendor / type filters and comboboxes. */
export function distinctValues(
  rows: Array<{ vendor: string | null; productType: string | null }>,
  field: "vendor" | "productType",
): string[] {
  const set = new Set<string>();
  for (const r of rows) {
    const v = r[field]?.trim();
    if (v) set.add(v);
  }
  return [...set].sort((a, b) => a.localeCompare(b));
}

/** Every collection with its title in `locale` (else English), for filters and pickers. */
export async function listCollectionOptions(
  db: DrizzleD1Database,
  locale = "en",
): Promise<CollectionOption[]> {
  const [cols, locs] = await Promise.all([
    db
      .select({
        id: shopCollections.id,
        slug: shopCollections.slug,
        kind: shopCollections.kind,
      })
      .from(shopCollections)
      .all(),
    db
      .select({
        collectionId: shopCollectionLocalizations.collectionId,
        locale: shopCollectionLocalizations.locale,
        title: shopCollectionLocalizations.title,
      })
      .from(shopCollectionLocalizations)
      .all(),
  ]);
  const locsBy = groupBy(locs, (l) => l.collectionId);
  return cols
    .map((c) => {
      const l = locsBy.get(c.id) ?? [];
      return {
        id: c.id,
        kind: c.kind,
        title: pickTitle(l, locale) ?? c.slug,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title));
}

/**
 * A manual collection's member rows in their stored order (position,
 * then product id). The collection editor posts its members back in
 * the order it was given and the save numbers them from 0, so any other
 * order reorders the collection on the storefront on every save, even
 * one that changes nothing.
 */
export function membersInOrder<
  T extends { productId: string; position: number },
>(members: readonly T[]): T[] {
  return [...members].sort(
    (a, b) =>
      a.position - b.position ||
      (a.productId < b.productId ? -1 : a.productId > b.productId ? 1 : 0),
  );
}

/** Manual collections a product belongs to. */
export async function productCollectionIds(
  db: DrizzleD1Database,
  productId: string,
): Promise<string[]> {
  const rows = await db
    .select({ id: shopCollectionProducts.collectionId })
    .from(shopCollectionProducts)
    .where(eq(shopCollectionProducts.productId, productId))
    .all();
  return rows.map((r) => r.id);
}

async function manualCollectionIds(
  db: DrizzleD1Database,
): Promise<Set<string>> {
  const rows = await db
    .select({ id: shopCollections.id })
    .from(shopCollections)
    .where(eq(shopCollections.kind, "manual"))
    .all();
  return new Set(rows.map((r) => r.id));
}

async function nextPosition(
  db: DrizzleD1Database,
  collectionId: string,
): Promise<number> {
  const row = await db
    .select({
      max: sql<number | null>`max(${shopCollectionProducts.position})`,
    })
    .from(shopCollectionProducts)
    .where(eq(shopCollectionProducts.collectionId, collectionId))
    .get();
  return (row?.max ?? -1) + 1;
}

/**
 * Make one product's manual-collection membership equal `wanted`.
 * Rows for other products are untouched; a product joining a collection
 * goes to the end of it. Ids that are not manual collections are
 * ignored (smart collections compute their own members).
 * Returns the ids actually added and removed.
 */
export async function setProductCollections(
  db: DrizzleD1Database,
  productId: string,
  wanted: readonly string[],
): Promise<{ added: string[]; removed: string[] }> {
  const manual = await manualCollectionIds(db);
  const target = new Set(wanted.filter((id) => manual.has(id)));
  const current = (await productCollectionIds(db, productId)).filter((id) =>
    manual.has(id),
  );
  const removed = current.filter((id) => !target.has(id));
  const added = [...target].filter((id) => !current.includes(id));
  if (removed.length) {
    await db
      .delete(shopCollectionProducts)
      .where(
        and(
          eq(shopCollectionProducts.productId, productId),
          inArray(shopCollectionProducts.collectionId, removed),
        ),
      );
  }
  for (const collectionId of added) {
    await db.insert(shopCollectionProducts).values({
      collectionId,
      productId,
      position: await nextPosition(db, collectionId),
    });
  }
  return { added, removed };
}

/**
 * Append products to a manual collection (bulk "Add to collection").
 * Members already in it keep their place. Returns how many were added,
 * or null when the id is not a manual collection.
 */
export async function addProductsToCollection(
  db: DrizzleD1Database,
  collectionId: string,
  productIds: readonly string[],
): Promise<number | null> {
  const manual = await manualCollectionIds(db);
  if (!manual.has(collectionId)) return null;
  const existing = new Set(
    (
      await db
        .select({ id: shopCollectionProducts.productId })
        .from(shopCollectionProducts)
        .where(eq(shopCollectionProducts.collectionId, collectionId))
        .all()
    ).map((r) => r.id),
  );
  const fresh = [...new Set(productIds)].filter((id) => !existing.has(id));
  if (fresh.length === 0) return 0;
  // Only real products: a stale id would otherwise trip the FK.
  const known = new Set<string>();
  for (let i = 0; i < fresh.length; i += 90) {
    const rows = await db
      .select({ id: shopProducts.id })
      .from(shopProducts)
      .where(inArray(shopProducts.id, fresh.slice(i, i + 90)))
      .all();
    for (const r of rows) known.add(r.id);
  }
  const toAdd = fresh.filter((id) => known.has(id));
  let position = await nextPosition(db, collectionId);
  // 3 bound values per row; 30 rows stays well under D1's 100.
  for (let i = 0; i < toAdd.length; i += 30) {
    await db.insert(shopCollectionProducts).values(
      toAdd.slice(i, i + 30).map((productId) => ({
        collectionId,
        productId,
        position: position++,
      })),
    );
  }
  return toAdd.length;
}
