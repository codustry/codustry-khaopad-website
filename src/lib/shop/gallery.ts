/**
 * Product gallery helpers shared by the editor (reordering) and the
 * storefront (which images to show). Pure, so both sides are unit
 * tested without a browser or a database.
 */

/** Upper bound on gallery images per product. */
export const MAX_PRODUCT_MEDIA = 50;

export type GalleryImage = { mediaId: string; alt: string | null };

/**
 * A copy of `list` with the item at `from` moved to `to`. Out-of-range
 * indices are clamped; a no-op move returns an equal copy.
 */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  const out = [...list];
  if (out.length === 0) return out;
  const src = Math.max(0, Math.min(out.length - 1, from));
  const dst = Math.max(0, Math.min(out.length - 1, to));
  if (src === dst) return out;
  const [item] = out.splice(src, 1);
  out.splice(dst, 0, item);
  return out;
}

/**
 * What the storefront shows: the gallery in order, or the featured image
 * alone when the product has no gallery rows (products saved before the
 * gallery existed, or written by an API client that only sets
 * `featured_media_id`). Empty when there is neither.
 */
export function storefrontGallery(
  gallery: readonly GalleryImage[],
  featuredMediaId: string | null,
): GalleryImage[] {
  if (gallery.length > 0) return [...gallery];
  return featuredMediaId ? [{ mediaId: featuredMediaId, alt: null }] : [];
}
