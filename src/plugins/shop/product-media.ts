/**
 * Product gallery (0057): ordered images per product.
 *
 * Invariant kept by every write here: `shop_products.featured_media_id`
 * equals the gallery's first image (position 0), or NULL when the
 * gallery is empty. Readers that only know the featured column (cards,
 * JSON-LD, og:image, feeds, the Admin API's older clients) therefore stay
 * correct without reading this table.
 *
 * Positions are rewritten as 0..n-1 on every change, so they never have
 * gaps or ties.
 *
 * New media ids are checked against the media library; ids the product
 * already references (its gallery or its featured image) are accepted
 * as-is, so a product whose image was later deleted from the library can
 * still be saved.
 */
import { drizzle } from "drizzle-orm/d1";
import { asc, eq, inArray } from "drizzle-orm";
import { media } from "$lib/server/content/schema";
import { markProductChanged } from "$lib/server/shop/cache-purge";
import { MAX_PRODUCT_MEDIA, type GalleryImage } from "$lib/shop/gallery";
import { shopProductMedia, shopProducts } from "./schema";
import { ShopValidationError } from "./service";

const MEDIA_ID = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_ALT = 500;

export type ProductMediaInput = { mediaId: string; alt?: string | null };

type Db = ReturnType<typeof drizzle>;

/** The gallery in order. */
export async function listProductMedia(
  d1: D1Database,
  productId: string,
): Promise<GalleryImage[]> {
  const rows = await drizzle(d1)
    .select({ mediaId: shopProductMedia.mediaId, alt: shopProductMedia.alt })
    .from(shopProductMedia)
    .where(eq(shopProductMedia.productId, productId))
    .orderBy(asc(shopProductMedia.position), asc(shopProductMedia.mediaId))
    .all();
  return rows;
}

/** Galleries for many products in one read (Admin API list). */
export async function listProductMediaFor(
  d1: D1Database,
  productIds: string[],
): Promise<Map<string, GalleryImage[]>> {
  const out = new Map<string, GalleryImage[]>();
  if (productIds.length === 0) return out;
  const db = drizzle(d1);
  // Chunked: D1 caps bound parameters per statement.
  for (let i = 0; i < productIds.length; i += 90) {
    const chunk = productIds.slice(i, i + 90);
    const rows = await db
      .select()
      .from(shopProductMedia)
      .where(inArray(shopProductMedia.productId, chunk))
      .orderBy(asc(shopProductMedia.position), asc(shopProductMedia.mediaId))
      .all();
    for (const r of rows) {
      const list = out.get(r.productId) ?? [];
      list.push({ mediaId: r.mediaId, alt: r.alt });
      out.set(r.productId, list);
    }
  }
  return out;
}

async function productRow(db: Db, productId: string) {
  const row = await db
    .select({
      id: shopProducts.id,
      featuredMediaId: shopProducts.featuredMediaId,
    })
    .from(shopProducts)
    .where(eq(shopProducts.id, productId))
    .get();
  if (!row) throw new ShopValidationError(`Product ${productId} not found`);
  return row;
}

/** Trims, checks shape and length, rejects duplicates. */
export function normalizeMediaInput(
  items: readonly ProductMediaInput[],
): Array<{ mediaId: string; alt: string | null }> {
  if (items.length > MAX_PRODUCT_MEDIA) {
    throw new ShopValidationError(
      `A product can have at most ${MAX_PRODUCT_MEDIA} images`,
      "media",
    );
  }
  const seen = new Set<string>();
  return items.map((item) => {
    const mediaId = String(item.mediaId ?? "").trim();
    if (!MEDIA_ID.test(mediaId)) {
      throw new ShopValidationError("Invalid media id", "media");
    }
    if (seen.has(mediaId)) {
      throw new ShopValidationError(
        "The same image is in the gallery twice",
        "media",
      );
    }
    seen.add(mediaId);
    const alt = item.alt?.replace(/\s+/g, " ").trim().slice(0, MAX_ALT);
    return { mediaId, alt: alt || null };
  });
}

/** Throws unless every id not already referenced exists in the library. */
async function assertMediaExist(
  db: Db,
  ids: string[],
  known: Set<string>,
): Promise<void> {
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length === 0) return;
  const found = await db
    .select({ id: media.id })
    .from(media)
    .where(inArray(media.id, unknown))
    .all();
  const have = new Set(found.map((f) => f.id));
  const missing = unknown.find((id) => !have.has(id));
  if (missing) {
    throw new ShopValidationError(
      `Image ${missing} is not in the media library`,
      "media",
    );
  }
}

/**
 * Every check `setProductMedia` makes, without writing anything; returns
 * the normalised list. The product editor runs it before its first
 * write, so a bad gallery cannot fail the save halfway through.
 */
export async function validateProductMedia(
  d1: D1Database,
  productId: string,
  items: readonly ProductMediaInput[],
): Promise<Array<{ mediaId: string; alt: string | null }>> {
  const db = drizzle(d1);
  const product = await productRow(db, productId);
  const list = normalizeMediaInput(items);
  const current = await listProductMedia(d1, productId);
  const known = new Set(current.map((c) => c.mediaId));
  if (product.featuredMediaId) known.add(product.featuredMediaId);
  await assertMediaExist(
    db,
    list.map((l) => l.mediaId),
    known,
  );
  return list;
}

/**
 * Replaces the whole gallery with `items`, in order, and sets the
 * featured image to the first one (NULL when empty). The editor's save
 * uses this; the granular methods below are built on it.
 */
export async function setProductMedia(
  d1: D1Database,
  productId: string,
  items: readonly ProductMediaInput[],
): Promise<GalleryImage[]> {
  const list = await validateProductMedia(d1, productId, items);

  const statements = [
    d1
      .prepare(`DELETE FROM shop_product_media WHERE product_id = ?1`)
      .bind(productId),
    ...list.map((l, position) =>
      d1
        .prepare(
          `INSERT INTO shop_product_media (product_id, media_id, position, alt) VALUES (?1, ?2, ?3, ?4)`,
        )
        .bind(productId, l.mediaId, position, l.alt),
    ),
    d1
      .prepare(
        `UPDATE shop_products SET featured_media_id = ?1, updated_at = ?2 WHERE id = ?3`,
      )
      .bind(list[0]?.mediaId ?? null, new Date().toISOString(), productId),
  ];
  // One batch: D1 runs it as a single transaction, so a failure never
  // leaves the gallery half rewritten.
  await d1.batch(statements);
  markProductChanged(productId);
  return list;
}

/**
 * Appends images to the end of the gallery. Ids already in the gallery
 * are skipped (not moved). When the gallery was empty, the first added
 * image becomes the featured image.
 */
export async function addProductMedia(
  d1: D1Database,
  productId: string,
  items: readonly ProductMediaInput[],
): Promise<GalleryImage[]> {
  const current = await listProductMedia(d1, productId);
  const have = new Set(current.map((c) => c.mediaId));
  const additions = normalizeMediaInput(items).filter(
    (i) => !have.has(i.mediaId),
  );
  return setProductMedia(d1, productId, [...current, ...additions]);
}

/** Removes one image; the next one becomes featured if it was first. */
export async function removeProductMedia(
  d1: D1Database,
  productId: string,
  mediaId: string,
): Promise<GalleryImage[]> {
  const current = await listProductMedia(d1, productId);
  if (!current.some((c) => c.mediaId === mediaId)) {
    throw new ShopValidationError("That image is not in the gallery", "media");
  }
  return setProductMedia(
    d1,
    productId,
    current.filter((c) => c.mediaId !== mediaId),
  );
}

/**
 * Puts the gallery in the given order. `orderedMediaIds` must name every
 * current image exactly once, so a stale client cannot drop an image by
 * reordering.
 */
export async function reorderProductMedia(
  d1: D1Database,
  productId: string,
  orderedMediaIds: readonly string[],
): Promise<GalleryImage[]> {
  const current = await listProductMedia(d1, productId);
  const byId = new Map(current.map((c) => [c.mediaId, c]));
  const unique = new Set(orderedMediaIds);
  if (
    unique.size !== orderedMediaIds.length ||
    orderedMediaIds.length !== current.length ||
    orderedMediaIds.some((id) => !byId.has(id))
  ) {
    throw new ShopValidationError(
      "The new order must list every gallery image exactly once",
      "media",
    );
  }
  return setProductMedia(
    d1,
    productId,
    orderedMediaIds.map((id) => byId.get(id)!),
  );
}

/**
 * Makes `mediaId` the featured image by moving it to the front of the
 * gallery, adding it first if it is not there yet.
 */
export async function setFeaturedMedia(
  d1: D1Database,
  productId: string,
  mediaId: string,
): Promise<GalleryImage[]> {
  const current = await listProductMedia(d1, productId);
  const existing = current.find((c) => c.mediaId === mediaId);
  return setProductMedia(d1, productId, [
    existing ?? { mediaId, alt: null },
    ...current.filter((c) => c.mediaId !== mediaId),
  ]);
}

/**
 * Keeps the gallery in step with a direct write to `featured_media_id`
 * (createProduct, updateProduct): a non-null id moves to (or is added
 * at) the front; null removes the image that was first, so the next one
 * becomes featured. No media-library check, matching what those writers
 * already accepted.
 */
export async function syncFeaturedIntoGallery(
  d1: D1Database,
  productId: string,
  mediaId: string | null,
): Promise<void> {
  const current = await listProductMedia(d1, productId);
  let next: Array<{ mediaId: string; alt: string | null }>;
  if (mediaId) {
    if (current[0]?.mediaId === mediaId) return;
    const existing = current.find((c) => c.mediaId === mediaId);
    next = [
      existing ?? { mediaId, alt: null },
      ...current.filter((c) => c.mediaId !== mediaId),
    ];
  } else {
    if (current.length === 0) return;
    next = current.slice(1);
  }
  next = next.slice(0, MAX_PRODUCT_MEDIA);
  await d1.batch([
    d1
      .prepare(`DELETE FROM shop_product_media WHERE product_id = ?1`)
      .bind(productId),
    ...next.map((l, position) =>
      d1
        .prepare(
          `INSERT INTO shop_product_media (product_id, media_id, position, alt) VALUES (?1, ?2, ?3, ?4)`,
        )
        .bind(productId, l.mediaId, position, l.alt),
    ),
    d1
      .prepare(`UPDATE shop_products SET featured_media_id = ?1 WHERE id = ?2`)
      .bind(next[0]?.mediaId ?? null, productId),
  ]);
}
