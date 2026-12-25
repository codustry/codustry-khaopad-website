/**
 * /admin/shop/products/[id] — product editor.
 *
 * One form, one SaveBar (benchmark §4.5): `?/save` writes the per-locale
 * title/description, status, vendor/type, tags, collections, featured
 * image, per-variant price/compare-at/SKU/barcode/image, the bundle
 * config, and any staged stock adjustments.
 *
 * Stock keeps the ledger semantics of the old per-row "Apply" button:
 * each changed row is one `adjustInventory(delta)` call with its own
 * audit row and back-in-stock notify, refused while a connector owns
 * that SKU's stock. `?/adjustInventory`, `?/setStatus` and `?/delete`
 * stay as single-purpose actions.
 */
import { background } from "$lib/server/background";
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { notifyBackInStock } from "$plugins/shop/back-in-stock";
import { dispatchEvent } from "$lib/server/webhooks";
import { stockOwner } from "$lib/server/connectors/tonbab";
import {
  distinctValues,
  listCollectionOptions,
  productCollectionIds,
  setProductCollections,
} from "$lib/server/shop/admin-products";
import {
  existingVariantIds,
  parseIdList,
  parseMediaId,
  parseStockInt,
  parseTags,
  parseVariantFields,
  type VariantFields,
} from "$lib/server/shop/product-form";
import { shopProducts } from "$plugins/shop/schema";
import type { Actions, PageServerLoad } from "./$types";

const STATUSES = ["draft", "active", "archived"] as const;
type Status = (typeof STATUSES)[number];

export const load: PageServerLoad = async ({ locals, platform, params }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can access this area.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const svc = new ShopService(env.DB);
  const db = drizzle(env.DB);
  const product = await svc.getProduct(params.id);
  if (!product) throw error(404, "Product not found");
  const [bundleCandidates, owner, collections, memberOf, facets] =
    await Promise.all([
      // #165: options for the bundle component picker. Excludes this
      // product's own variants and every bundle product, so the picker
      // cannot offer a choice setBundleComponents would reject.
      svc.listBundleCandidateVariants(params.id),
      // Connectors phase 1: while a connector owns stock (Tonbab paired),
      // counts for variants with a SKU are changed there, not here.
      stockOwner(env.DB),
      listCollectionOptions(db),
      productCollectionIds(db, params.id),
      db
        .select({
          vendor: shopProducts.vendor,
          productType: shopProducts.productType,
        })
        .from(shopProducts)
        .all(),
    ]);
  return {
    product,
    bundleCandidates,
    stockOwner: owner?.name ?? null,
    collections,
    collectionIds: memberOf,
    vendors: distinctValues(facets, "vendor"),
    productTypes: distinctValues(facets, "productType"),
  };
};

type Env = NonNullable<App.Platform["env"]>;

/**
 * One stock adjustment, exactly as the per-row action always did it:
 * refused while a connector owns the SKU, `adjustInventory(delta)`, an
 * audit row, and a back-in-stock notify on any increase.
 */
async function applyAdjustment(
  env: Env,
  platform: App.Platform | undefined,
  userId: string,
  productId: string,
  variantId: string,
  delta: number,
): Promise<{ onHand: number } | { status: number; error: string }> {
  const svc = new ShopService(env.DB);
  const owner = await stockOwner(env.DB);
  if (owner) {
    const variant = await env.DB.prepare(
      `SELECT sku FROM shop_product_variants WHERE id = ?1`,
    )
      .bind(variantId)
      .first<{ sku: string | null }>();
    if (variant?.sku) {
      return {
        status: 409,
        error: `Stock for ${variant.sku} is managed in ${owner.name}. Change it there.`,
      };
    }
  }
  try {
    const result = await svc.adjustInventory(variantId, Math.trunc(delta));
    await logAudit(env.DB, userId, "inventory.adjusted", variantId, {
      delta,
      productId,
      newOnHand: result.onHand,
    });
    // Back-in-stock notify (v3.17 D4): fire on any on_hand INCREASE.
    // Fire-and-forget — restock mail is best-effort and must never
    // delay or fail the admin's stock adjustment.
    if (delta > 0) {
      background(platform, notifyBackInStock(env, env.DB, variantId));
    }
    return { onHand: result.onHand };
  } catch (err) {
    if (err instanceof ShopValidationError) {
      return { status: 400, error: err.message };
    }
    throw err;
  }
}

export const actions: Actions = {
  save: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });

    const fd = await request.formData();
    const titleEn = String(fd.get("title_en") ?? "").trim();
    const descEn = String(fd.get("description_en") ?? "").trim();
    const titleTh = String(fd.get("title_th") ?? "").trim();
    const descTh = String(fd.get("description_th") ?? "").trim();
    const vendor = String(fd.get("vendor") ?? "")
      .trim()
      .slice(0, 200);
    const productType = String(fd.get("product_type") ?? "")
      .trim()
      .slice(0, 200);
    const statusRaw = String(fd.get("status") ?? "");
    const status = (STATUSES as readonly string[]).includes(statusRaw)
      ? (statusRaw as Status)
      : null;
    const tags = parseTags(fd);
    const collectionIds = parseIdList(fd, "collection_ids");
    const featuredMediaId = parseMediaId(fd, "featured_media_id");

    if (!titleEn) {
      return fail(400, {
        error: "English title is required",
        field: "title_en",
      });
    }

    // Per-variant fields arrive as variant_<id>_price / _compare_at /
    // _sku / _barcode / _media, plus a staged stock delta in _adjust.
    const variantUpdates: Array<VariantFields & { id: string }> = [];
    const adjustments: Array<{ id: string; delta: number }> = [];
    for (const id of existingVariantIds(fd)) {
      const fields = parseVariantFields(fd, `variant_${id}`);
      if ("error" in fields) return fail(400, fields);
      variantUpdates.push({ id, ...fields });
      const delta = parseStockInt(
        String(fd.get(`variant_${id}_adjust`) ?? ""),
        -1_000_000,
      );
      if (delta === null) {
        return fail(400, {
          error: "Stock adjustment must be a whole number",
          field: `variant_${id}_adjust`,
        });
      }
      if (delta !== 0) adjustments.push({ id, delta });
    }

    // ── Bundle components (#165) ──
    // The picker posts parallel arrays: one bundle_component_variant
    // and one bundle_component_qty per row, in DOM order. Blank rows
    // (the merchant added a row but picked nothing) are dropped rather
    // than rejected — an empty select is an unfinished thought, not an
    // error worth blocking a save over.
    const isBundle = fd.get("is_bundle") === "on";
    const componentVariantIds = fd
      .getAll("bundle_component_variant")
      .map((v) => String(v).trim());
    const componentQtys = fd
      .getAll("bundle_component_qty")
      .map((v) => String(v).trim());
    const bundleComponents: Array<{
      componentVariantId: string;
      quantity: number;
    }> = [];
    for (const [i, variantId] of componentVariantIds.entries()) {
      if (!variantId) continue;
      const qty = Number(componentQtys[i] ?? "1");
      if (!Number.isInteger(qty) || qty <= 0 || qty > 10_000) {
        return fail(400, {
          error: "Bundle quantity must be a whole number between 1 and 10,000",
          field: "bundle_component_qty",
        });
      }
      bundleComponents.push({ componentVariantId: variantId, quantity: qty });
    }

    const svc = new ShopService(env.DB);
    const product = await svc.getProduct(params.id);
    if (!product) return fail(404, { error: "Product not found" });

    // Only this product's variants: a hand-edited field name must not
    // reach another product's row.
    const ownIds = new Set(product.variants.map((v) => v.id));
    if (
      variantUpdates.some((v) => !ownIds.has(v.id)) ||
      adjustments.some((a) => !ownIds.has(a.id))
    ) {
      return fail(400, { error: "Unknown variant", field: "variant" });
    }

    const statusChanged = status !== null && status !== product.status;
    if (
      statusChanged &&
      status === "archived" &&
      !hasRole(locals.user, "admin")
    ) {
      return fail(403, {
        error: "Only admins can archive products",
        field: "status",
      });
    }

    // Refuse before writing anything if a staged adjustment targets
    // stock a connector owns, so the save never lands half-applied.
    if (adjustments.length) {
      const owner = await stockOwner(env.DB);
      if (owner) {
        const managed = adjustments
          .map((a) => product.variants.find((v) => v.id === a.id))
          .find((v) => v?.sku);
        if (managed) {
          return fail(409, {
            error: `Stock for ${managed.sku} is managed in ${owner.name}. Change it there.`,
            field: `variant_${managed.id}_adjust`,
          });
        }
      }
    }

    try {
      await svc.updateProduct(params.id, {
        vendor: vendor || null,
        productType: productType || null,
        isBundle,
        tags,
        featuredMediaId,
      });
      // upsertLocalization refreshes products_fts after each write —
      // the reason edited titles don't go stale in search (#160 A3).
      await svc.upsertLocalization(params.id, "en", {
        title: titleEn,
        descriptionMarkdown: descEn || null,
      });
      await svc.upsertLocalization(params.id, "th", {
        title: titleTh,
        descriptionMarkdown: descTh || null,
      });
      for (const v of variantUpdates) {
        await svc.updateVariant(v.id, {
          priceSatang: v.priceSatang,
          compareAtSatang: v.compareAtSatang,
          sku: v.sku,
          barcode: v.barcode,
          mediaId: v.mediaId,
        });
      }
      await setProductCollections(drizzle(env.DB), params.id, collectionIds);
      if (statusChanged && status) {
        await svc.updateProductStatus(params.id, status);
      }
      // Components hang off the bundle VARIANT, and the editor's picker
      // is per-product, so it targets the product's first variant —
      // the single-variant shape a fixed bundle has in practice. A
      // multi-variant bundle would need a per-variant picker; that is
      // deliberately out of scope for D7 ("a bundle product type
      // referencing component variants at a fixed price").
      //
      // Turning the bundle flag OFF clears the component rows too:
      // leaving them behind would keep the expansion path live for a
      // product the merchant has decided is no longer a bundle.
      const bundleVariantId = product.variants[0]?.id;
      if (bundleVariantId) {
        await svc.setBundleComponents(
          bundleVariantId,
          isBundle ? bundleComponents : [],
        );
      }
    } catch (err) {
      if (err instanceof ShopValidationError) {
        return fail(400, { error: err.message, field: err.field });
      }
      throw err;
    }

    await logAudit(env.DB, locals.user.id, "product.updated", params.id, {
      change: statusChanged ? `content, status → ${status}` : "content",
      title: titleEn,
      variantCount: variantUpdates.length,
    });
    background(
      platform,
      dispatchEvent(locals.content, {
        event: "product.updated",
        payload: statusChanged
          ? { id: params.id, change: "status", status }
          : { id: params.id, change: "content" },
      }),
    );

    // Stock last: each staged row is one ledger adjustment, as before.
    // On a failure the rows already applied are reported back, so the
    // form clears them and a retry cannot apply them twice.
    const applied: string[] = [];
    for (const a of adjustments) {
      const result = await applyAdjustment(
        env,
        platform,
        locals.user.id,
        params.id,
        a.id,
        a.delta,
      );
      if ("error" in result) {
        return fail(result.status, {
          error: result.error,
          field: `variant_${a.id}_adjust`,
          applied,
        });
      }
      applied.push(a.id);
    }
    return { success: true, message: "Product saved" };
  },

  setStatus: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const status = String(fd.get("status") ?? "") as
      "draft" | "active" | "archived";
    if (!["draft", "active", "archived"].includes(status)) {
      return fail(400, { error: "Invalid status" });
    }
    if (status === "archived" && !hasRole(locals.user, "admin")) {
      return fail(403, { error: "Only admins can archive products" });
    }
    const svc = new ShopService(env.DB);
    await svc.updateProductStatus(params.id, status);
    await logAudit(env.DB, locals.user.id, "product.updated", params.id, {
      change: `status → ${status}`,
    });
    // #113: product.updated was registered at plugin boot but never
    // fired — emit on the write path (fire-and-forget).
    background(
      platform,
      dispatchEvent(locals.content, {
        event: "product.updated",
        payload: { id: params.id, change: "status", status },
      }),
    );
    return { success: true, message: `Status changed to ${status}` };
  },

  adjustInventory: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const variantId = String(fd.get("variantId") ?? "");
    const delta = Number(fd.get("delta") ?? "0");
    if (!variantId) return fail(400, { error: "Missing variantId" });
    if (!Number.isFinite(delta) || Math.abs(delta) > 1_000_000) {
      return fail(400, { error: "Delta must be a reasonable integer" });
    }
    const result = await applyAdjustment(
      env,
      platform,
      locals.user.id,
      params.id,
      variantId,
      delta,
    );
    if ("error" in result) return fail(result.status, { error: result.error });
    return {
      success: true,
      message: `Inventory adjusted (+${delta}, on_hand=${result.onHand})`,
    };
  },

  delete: async ({ locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const svc = new ShopService(env.DB);
    await svc.deleteProduct(params.id);
    await logAudit(env.DB, locals.user.id, "product.deleted", params.id, {});
    throw redirect(303, "/admin/shop/products");
  },
};
