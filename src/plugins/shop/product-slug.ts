/**
 * Product slug rename.
 *
 * Product URLs are `/{locale}/products/{slug}`. Renaming the slug used
 * to be impossible from the editor; now it is allowed, and every rename
 * leaves a 301 from the old URL (see $lib/server/seo/redirects.ts) so
 * links, bookmarks and search results keep working.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, ne } from "drizzle-orm";
import { slugify } from "$lib/utils";
import { recordSlugChange } from "$lib/server/seo/redirects";
import { shopProducts } from "./schema";
import { ShopValidationError } from "./service";

/**
 * Rename a product's slug. Returns the old and new slug when it changed,
 * or null when the input normalizes to the current slug (a no-op).
 */
export async function renameProductSlug(
  d1: D1Database,
  productId: string,
  input: string,
): Promise<{ from: string; to: string } | null> {
  const slug = slugify(input);
  if (!slug) {
    throw new ShopValidationError(
      "Slug must contain at least one English letter or digit.",
      "slug",
    );
  }
  const db = drizzle(d1);
  const current = await db
    .select({ slug: shopProducts.slug })
    .from(shopProducts)
    .where(eq(shopProducts.id, productId))
    .get();
  if (!current) throw new ShopValidationError("Product not found");
  if (current.slug === slug) return null;

  const clash = await db
    .select({ id: shopProducts.id })
    .from(shopProducts)
    .where(and(eq(shopProducts.slug, slug), ne(shopProducts.id, productId)))
    .get();
  if (clash) {
    throw new ShopValidationError(
      `A product with slug "${slug}" already exists.`,
      "slug",
    );
  }

  await db
    .update(shopProducts)
    .set({ slug, updatedAt: new Date().toISOString() })
    .where(eq(shopProducts.id, productId));
  // After the UPDATE: a failed rename must not leave a redirect behind.
  await recordSlugChange(db, "/products", current.slug, slug);
  return { from: current.slug, to: slug };
}
