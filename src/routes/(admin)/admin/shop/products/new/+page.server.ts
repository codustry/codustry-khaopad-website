/**
 * /admin/shop/products/new — create a product in one pass.
 *
 * The same form as the editor (benchmark §4.5): title and description
 * per locale, status, media, options with their full variant matrix
 * (price, compare-at, SKU, barcode, image and opening stock per row),
 * vendor/type, tags and collections. One submit creates everything and
 * lands on the editor; there is no second pass to add variants.
 *
 * Opening stock is `createProduct`'s `initialOnHand`, the same path the
 * service has always used for a new variant's first inventory level.
 */
import { fail, redirect, error } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { inArray } from "drizzle-orm";
import { shopProductVariants, shopProducts } from "$plugins/shop/schema";
import {
  distinctValues,
  listCollectionOptions,
  setProductCollections,
} from "$lib/server/shop/admin-products";
import {
  parseGallery,
  parseIdList,
  parseMediaId,
  parseNewVariants,
  parseOptions,
  parseTags,
  parseVariantExtras,
  type VariantExtras,
} from "$lib/server/shop/product-form";
import { comboKey } from "$lib/shop/variant-matrix";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can access this area.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const db = drizzle(env.DB);
  const [collections, facets] = await Promise.all([
    listCollectionOptions(db, locals.locale ?? "en"),
    db
      .select({
        vendor: shopProducts.vendor,
        productType: shopProducts.productType,
      })
      .from(shopProducts)
      .all(),
  ]);
  return {
    collections,
    vendors: distinctValues(facets, "vendor"),
    productTypes: distinctValues(facets, "productType"),
  };
};

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor")) {
      return fail(403, { error: "Forbidden" });
    }
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });

    const fd = await request.formData();
    const titleEn = String(fd.get("title_en") ?? "").trim();
    const titleTh = String(fd.get("title_th") ?? "").trim();
    const descEn = String(fd.get("description_en") ?? "").trim();
    const descTh = String(fd.get("description_th") ?? "").trim();
    const status = String(fd.get("status") ?? "draft");
    const vendor = String(fd.get("vendor") ?? "")
      .trim()
      .slice(0, 200);
    const productType = String(fd.get("product_type") ?? "")
      .trim()
      .slice(0, 200);

    if (!titleEn) {
      return fail(400, {
        error: "English title is required",
        field: "title_en",
      });
    }
    if (status !== "draft" && status !== "active") {
      return fail(400, { error: "Invalid status", field: "status" });
    }

    const options = parseOptions(fd);
    if ("error" in options) return fail(400, options);
    const rows = parseNewVariants(fd, options);
    if ("error" in rows) return fail(400, rows);
    const extras: VariantExtras[] = [];
    for (const row of rows) {
      const parsed = parseVariantExtras(fd, `variant_${comboKey(row.combo)}`);
      if ("error" in parsed) return fail(400, parsed);
      extras.push(parsed);
    }
    const gallery = parseGallery(fd);

    // createProduct writes the product row before its variants, so a
    // taken SKU must be caught first or it would leave a product with
    // no variants behind.
    const skus = rows.map((r) => r.sku).filter((s): s is string => Boolean(s));
    for (let i = 0; i < skus.length; i += 90) {
      const taken = await drizzle(env.DB)
        .select({ sku: shopProductVariants.sku })
        .from(shopProductVariants)
        .where(inArray(shopProductVariants.sku, skus.slice(i, i + 90)))
        .limit(1)
        .get();
      if (taken?.sku) {
        return fail(400, {
          error: `SKU "${taken.sku}" is already used by another variant.`,
          field: "sku",
        });
      }
    }

    // Option and value ids are minted here so the variant rows can
    // reference them in the same createProduct call.
    const optionInputs = options.map((opt, oi) => ({
      id: nanoid(),
      name: opt.name,
      position: oi + 1,
      values: opt.values.map((value, vi) => ({
        id: nanoid(),
        value,
        sortOrder: vi,
      })),
    }));

    const svc = new ShopService(env.DB);
    let productId: string;
    try {
      productId = await svc.createProduct({
        status,
        vendor: vendor || null,
        productType: productType || null,
        tags: parseTags(fd),
        featuredMediaId: gallery
          ? (gallery[0]?.mediaId ?? null)
          : parseMediaId(fd, "featured_media_id"),
        localizations: {
          en: { title: titleEn, descriptionMarkdown: descEn || null },
          ...(titleTh
            ? { th: { title: titleTh, descriptionMarkdown: descTh || null } }
            : {}),
        },
        options: optionInputs,
        variants: rows.map((row, i) => ({
          sku: row.sku,
          barcode: row.barcode,
          priceSatang: row.priceSatang,
          compareAtSatang: row.compareAtSatang,
          mediaId: row.mediaId,
          position: i + 1,
          optionValueIds: row.combo.map(
            (vi, oi) => optionInputs[oi].values[vi].id,
          ),
          initialOnHand: row.initialOnHand,
          weightGrams: extras[i].weightGrams ?? null,
          costSatang: extras[i].costSatang ?? null,
          continueSellingWhenOutOfStock: extras[i].continueSelling ?? false,
        })),
      });
    } catch (err) {
      if (err instanceof ShopValidationError) {
        return fail(400, { error: err.message, field: err.field });
      }
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.includes("UNIQUE") && msg.includes("sku")) {
        return fail(400, {
          error: "One of these SKUs is already used by another product.",
          field: "sku",
        });
      }
      throw err;
    }

    // The rest of the gallery (createProduct stored the first image).
    if (gallery && gallery.length > 1) {
      try {
        await svc.setProductMedia(productId, gallery);
      } catch (err) {
        // The product exists by now; a bad gallery must not lose it.
        if (!(err instanceof ShopValidationError)) throw err;
        console.error("gallery on create failed", err.message);
      }
    }
    await setProductCollections(
      drizzle(env.DB),
      productId,
      parseIdList(fd, "collection_ids"),
    );
    await logAudit(env.DB, locals.user.id, "product.created", productId, {
      title: titleEn,
      variantCount: rows.length,
    });
    throw redirect(303, `/admin/shop/products/${productId}`);
  },
};
