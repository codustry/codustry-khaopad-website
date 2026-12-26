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
import { resolveOrigin } from "$lib/seo";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { notifyBackInStock } from "$plugins/shop/back-in-stock";
import { renameProductSlug } from "$plugins/shop/product-slug";
import { dispatchEvent } from "$lib/server/webhooks";
import { stockOwner } from "$lib/server/connectors/tonbab";
import { getActiveConnectorByKind } from "$lib/server/connectors/service";
import {
  productSyncEnabled,
  productSyncInfo,
  setTitleSyncOverride,
  updateFromSource,
} from "$lib/server/connectors/product-sync/engine";
import {
  distinctValues,
  listCollectionOptions,
  productCollectionIds,
  setProductCollections,
} from "$lib/server/shop/admin-products";
import {
  existingVariantIds,
  parseGallery,
  parseIdList,
  parseMediaId,
  parseStockInt,
  parseTags,
  parseVariantExtras,
  parseVariantFields,
  type VariantExtras,
  type VariantFields,
} from "$lib/server/shop/product-form";
import { parseBahtToSatang } from "$plugins/shop/money";
import { isDeletable } from "$plugins/shop/variant-editing";
import { shopProducts } from "$plugins/shop/schema";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

const STATUSES = ["draft", "active", "archived"] as const;
type Status = (typeof STATUSES)[number];

export const load: PageServerLoad = async ({
  locals,
  platform,
  params,
  url,
}) => {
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
  const variantIds = product.variants.map((v) => v.id);
  const [
    bundleCandidates,
    owner,
    collections,
    memberOf,
    facets,
    gallery,
    inventorySettings,
    usage,
    settings,
    sync,
    tonbab,
  ] = await Promise.all([
    // #165: options for the bundle component picker. Excludes this
    // product's own variants and every bundle product, so the picker
    // cannot offer a choice setBundleComponents would reject.
    svc.listBundleCandidateVariants(params.id),
    // Connectors phase 1: while a connector owns stock (Tonbab paired),
    // counts for variants with a SKU are changed there, not here.
    stockOwner(env.DB),
    listCollectionOptions(db, locals.locale ?? "en"),
    productCollectionIds(db, params.id),
    db
      .select({
        vendor: shopProducts.vendor,
        productType: shopProducts.productType,
      })
      .from(shopProducts)
      .all(),
    svc.listProductMedia(params.id),
    svc.getInventorySettings(variantIds),
    svc.variantUsage(variantIds),
    // Search-listing preview context (SeoPanel): public origin, site
    // name and title template, so the preview matches the real <head>.
    locals.content.getSettings().catch(() => null),
    // Product sync: which fields Tonbab owns for this product.
    productSyncInfo(env.DB, params.id),
    getActiveConnectorByKind(env.DB, "tonbab").catch(() => null),
  ]);
  // Products saved before the gallery existed open with their featured
  // image as the only gallery image.
  const galleryOrFeatured =
    gallery.length > 0 || !product.featuredMediaId
      ? gallery
      : [{ mediaId: product.featuredMediaId, alt: null }];
  const productUrlTemplate =
    typeof (tonbab?.config?.tonbab as Record<string, unknown> | undefined)
      ?.product_url_template === "string"
      ? ((tonbab!.config.tonbab as Record<string, unknown>)
          .product_url_template as string)
      : null;
  return {
    product,
    sync: {
      ...sync,
      enabled: productSyncEnabled(tonbab),
      // "Edit in Tonbab" link for the first source, when Tonbab sent a
      // URL template at activation.
      editUrl:
        productUrlTemplate && sync.sources[0]
          ? productUrlTemplate.replace(
              "{id}",
              encodeURIComponent(sync.sources[0].externalId),
            )
          : null,
    },
    bundleCandidates,
    stockOwner: owner?.name ?? null,
    collections,
    collectionIds: memberOf,
    vendors: distinctValues(facets, "vendor"),
    productTypes: distinctValues(facets, "productType"),
    gallery: galleryOrFeatured,
    // Admin-only per-variant data, kept out of the product graph.
    variantExtras: Object.fromEntries(
      variantIds.map((id) => {
        const inv = inventorySettings.get(id);
        return [
          id,
          {
            costSatang: inv?.costSatang ?? null,
            continueSelling: inv?.continueSellingWhenOutOfStock ?? false,
            deletable: isDeletable(usage.get(id)),
            orders: usage.get(id)?.orders ?? 0,
          },
        ];
      }),
    ),
    seoContext: {
      origin: resolveOrigin(url, env.PUBLIC_SITE_URL),
      siteName: settings?.siteName ?? "",
      titleTemplate: settings?.seoTitleTemplate ?? "",
    },
  };
};

const STRUCTURE_LOCKED_CHANGES = new Set([
  "option added",
  "option value added",
  "option value removed",
  "variant added",
  "variant deleted",
]);

/** Shared guard for the variant-structure actions. */
async function structureContext(
  locals: App.Locals,
  platform: App.Platform | undefined,
) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    return { failure: fail(403, { error: "Forbidden" }) } as const;
  }
  const env = platform?.env;
  if (!env) {
    return { failure: fail(503, { error: "Platform not ready" }) } as const;
  }
  return { env, user: locals.user, svc: new ShopService(env.DB) } as const;
}

/**
 * Runs one variant-structure change, logs it, and turns a validation
 * error into a 400 the editor shows in a toast.
 */
async function structureChange(
  event: {
    locals: App.Locals;
    platform: App.Platform | undefined;
    params: { id: string };
  },
  change: string,
  run: (svc: ShopService) => Promise<unknown>,
  message: string,
) {
  const ctx = await structureContext(event.locals, event.platform);
  if ("failure" in ctx) return ctx.failure;
  // Variants and options are Tonbab-owned on a synced product: they are
  // changed there and flow here. Archive/restore (web visibility) stay.
  if (STRUCTURE_LOCKED_CHANGES.has(change)) {
    const sync = await productSyncInfo(ctx.env.DB, event.params.id);
    if (sync.lockedFields.includes("variants")) {
      return fail(409, {
        error: m.shop_admin_err_variants_synced(),
        field: "variants",
      });
    }
  }
  try {
    await run(ctx.svc);
  } catch (err) {
    if (err instanceof ShopValidationError) {
      return fail(400, { error: err.message, field: err.field });
    }
    throw err;
  }
  await logAudit(ctx.env.DB, ctx.user.id, "product.updated", event.params.id, {
    change,
  });
  background(
    event.platform,
    dispatchEvent(event.locals.content, {
      event: "product.updated",
      payload: { id: event.params.id, change: "variants" },
    }),
  );
  return { success: true, message };
}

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
        error: m.shop_admin_err_stock_owned({
          sku: variant.sku,
          app: owner.name,
        }),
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
    const gallery = parseGallery(fd);
    // Optional: absent (older clients) or blank means "keep the slug".
    const slugInput = String(fd.get("slug") ?? "").trim();
    // Search-engine listing (0051): per-locale overrides + noindex.
    // Written only when the SEO card was on the form.
    const seoPresent = fd.has("seo_present");
    const seoText = (key: string, max: number) =>
      String(fd.get(key) ?? "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max);
    const seoTitleEn = seoText("seo_title_en", 200);
    const seoDescEn = seoText("seo_description_en", 500);
    const seoTitleTh = seoText("seo_title_th", 200);
    const seoDescTh = seoText("seo_description_th", 500);
    const noindex = fd.get("noindex") === "on";

    if (!titleEn) {
      return fail(400, {
        error: "English title is required",
        field: "title_en",
      });
    }

    // Per-variant fields arrive as variant_<id>_price / _compare_at /
    // _sku / _barcode / _media, plus a staged stock delta in _adjust.
    const variantUpdates: Array<
      VariantFields & { id: string; extras: VariantExtras }
    > = [];
    const adjustments: Array<{ id: string; delta: number }> = [];
    for (const id of existingVariantIds(fd)) {
      const fields = parseVariantFields(fd, `variant_${id}`);
      if ("error" in fields) return fail(400, fields);
      const extras = parseVariantExtras(fd, `variant_${id}`);
      if ("error" in extras) return fail(400, extras);
      variantUpdates.push({ id, ...fields, extras });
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

    // Product sync: fields Tonbab owns keep their stored values whatever
    // the form sent (a stale tab or a hand-edited request can never
    // overwrite them). See contracts/connectors/product-sync.md §1.
    const sync = await productSyncInfo(env.DB, params.id);
    const locked = new Set(sync.lockedFields);
    const linkedVariants = new Set(sync.linkedVariantIds);
    for (const v of variantUpdates) {
      if (!linkedVariants.has(v.id)) continue;
      const cur = product.variants.find((x) => x.id === v.id)!;
      if (locked.has("sku")) v.sku = cur.sku;
      if (locked.has("barcode")) v.barcode = cur.barcode;
      if (locked.has("price")) v.priceSatang = cur.priceSatang;
      if (locked.has("weight")) delete v.extras.weightGrams;
      if (locked.has("cost")) delete v.extras.costSatang;
    }
    const keepVendor = locked.has("vendor");
    const keepText = locked.has("title");
    const curEn = product.localizations.en;
    const curTh = product.localizations.th;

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
            error: m.shop_admin_err_stock_owned({
              sku: String(managed.sku),
              app: owner.name,
            }),
            field: `variant_${managed.id}_adjust`,
          });
        }
      }
    }

    const bundleVariantId = product.variants[0]?.id;
    let renamed: { from: string; to: string } | null = null;
    try {
      // Validate everything the writes below can refuse BEFORE the first
      // write. The writes are separate statements with no rollback, so a
      // refusal halfway (a duplicate SKU, a bad bundle component or
      // image) would otherwise leave the slug renamed, its 301 recorded
      // and the product fields saved while the editor reports a failure.
      await svc.assertVariantSkusAvailable(variantUpdates);
      if (gallery !== null) {
        await svc.validateProductMedia(params.id, gallery);
      }
      if (bundleVariantId) {
        await svc.validateBundleComponents(
          bundleVariantId,
          isBundle ? bundleComponents : [],
        );
      }
      // First write, so a slug clash fails the save before anything is
      // written.
      if (slugInput) {
        renamed = await renameProductSlug(env.DB, params.id, slugInput);
      }
      await svc.updateProduct(params.id, {
        ...(keepVendor ? {} : { vendor: vendor || null }),
        productType: productType || null,
        isBundle,
        tags,
        // With a gallery on the form, the featured image is its first
        // image (setProductMedia below writes both).
        ...(gallery === null ? { featuredMediaId } : {}),
        ...(seoPresent
          ? {
              noindex,
              // The editor shows and saves SEO per locale (seeded from
              // the legacy product-level values), so the legacy columns
              // are cleared: otherwise emptying a locale's override
              // would bring the old shared value back through the
              // storefront fallback.
              seoTitle: null,
              seoDescription: null,
            }
          : {}),
      });
      if (gallery !== null) {
        await svc.setProductMedia(params.id, gallery);
      }
      // upsertLocalization refreshes products_fts after each write —
      // the reason edited titles don't go stale in search (#160 A3).
      await svc.upsertLocalization(params.id, "en", {
        title: keepText && curEn ? curEn.title : titleEn,
        descriptionMarkdown:
          keepText && curEn
            ? (curEn.descriptionMarkdown ?? null)
            : descEn || null,
        ...(seoPresent
          ? { seoTitle: seoTitleEn || null, seoDescription: seoDescEn || null }
          : {}),
      });
      await svc.upsertLocalization(params.id, "th", {
        title: keepText ? (curTh?.title ?? "") : titleTh,
        descriptionMarkdown: keepText
          ? (curTh?.descriptionMarkdown ?? null)
          : descTh || null,
        ...(seoPresent
          ? { seoTitle: seoTitleTh || null, seoDescription: seoDescTh || null }
          : {}),
      });
      for (const v of variantUpdates) {
        await svc.updateVariant(v.id, {
          priceSatang: v.priceSatang,
          compareAtSatang: v.compareAtSatang,
          sku: v.sku,
          barcode: v.barcode,
          mediaId: v.mediaId,
          ...("weightGrams" in v.extras
            ? { weightGrams: v.extras.weightGrams }
            : {}),
        });
        const inventory: {
          costSatang?: number | null;
          continueSellingWhenOutOfStock?: boolean;
        } = {};
        if ("costSatang" in v.extras)
          inventory.costSatang = v.extras.costSatang;
        if ("continueSelling" in v.extras) {
          inventory.continueSellingWhenOutOfStock = v.extras.continueSelling;
        }
        await svc.updateInventorySettings(v.id, inventory);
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
      ...(renamed ? { slugFrom: renamed.from, slugTo: renamed.to } : {}),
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

  // ── Variant structure (applied at once, not on save) ──────────────
  // The editor only offers these while the form has no unsaved edits,
  // then reloads, so a structure change never mixes with staged fields.

  addOption: async (event) => {
    const fd = await event.request.formData();
    return structureChange(
      event,
      "option added",
      (svc) =>
        svc.addOption(
          event.params.id,
          String(fd.get("option_name") ?? ""),
          String(fd.get("option_value") ?? ""),
        ),
      "Option added",
    );
  },

  addOptionValue: async (event) => {
    const fd = await event.request.formData();
    return structureChange(
      event,
      "option value added",
      (svc) =>
        svc.addOptionValue(
          event.params.id,
          String(fd.get("option_id") ?? ""),
          String(fd.get("option_value") ?? ""),
        ),
      "Value added",
    );
  },

  removeOptionValue: async (event) => {
    const fd = await event.request.formData();
    return structureChange(
      event,
      "option value removed",
      (svc) =>
        svc.removeOptionValue(
          event.params.id,
          String(fd.get("value_id") ?? ""),
        ),
      "Value removed",
    );
  },

  addVariant: async (event) => {
    const fd = await event.request.formData();
    const priceSatang = parseBahtToSatang(String(fd.get("price") ?? ""));
    if (priceSatang === null || priceSatang <= 0) {
      return fail(400, {
        error: "Variant price must be a positive number (e.g. 199.50)",
        field: "price",
      });
    }
    const stock = parseStockInt(String(fd.get("stock") ?? ""), 0);
    if (stock === null) {
      return fail(400, {
        error: "Stock must be a whole number of 0 or more",
        field: "stock",
      });
    }
    const optionValueIds = fd
      .getAll("option_value_id")
      .map((v) => String(v).trim())
      .filter(Boolean);
    // Opening stock while a connector owns stock would bypass it.
    const ctx = await structureContext(event.locals, event.platform);
    if ("failure" in ctx) return ctx.failure;
    const sku = String(fd.get("sku") ?? "").trim();
    if (stock > 0 && sku && (await stockOwner(ctx.env.DB))) {
      return fail(409, {
        error: m.shop_admin_err_stock_owned_new(),
        field: "stock",
      });
    }
    return structureChange(
      event,
      "variant added",
      (svc) =>
        svc.addVariant(event.params.id, {
          optionValueIds,
          priceSatang,
          sku: sku || null,
          initialOnHand: stock,
        }),
      "Variant added",
    );
  },

  archiveVariant: async (event) => {
    const fd = await event.request.formData();
    return structureChange(
      event,
      "variant archived",
      (svc) =>
        svc.archiveVariant(event.params.id, String(fd.get("variant_id") ?? "")),
      "Variant archived",
    );
  },

  restoreVariant: async (event) => {
    const fd = await event.request.formData();
    return structureChange(
      event,
      "variant restored",
      (svc) =>
        svc.restoreVariant(event.params.id, String(fd.get("variant_id") ?? "")),
      "Variant restored",
    );
  },

  deleteVariant: async (event) => {
    if (!event.locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(event.locals.user, "admin")) {
      return fail(403, { error: "Only admins can delete variants" });
    }
    const fd = await event.request.formData();
    return structureChange(
      event,
      "variant deleted",
      (svc) =>
        svc.deleteVariant(event.params.id, String(fd.get("variant_id") ?? "")),
      "Variant deleted",
    );
  },

  /** "Update from Tonbab": re-apply the latest snapshot now. */
  syncFromTonbab: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const connector = await getActiveConnectorByKind(env.DB, "tonbab").catch(
      () => null,
    );
    if (!connector || !productSyncEnabled(connector)) {
      return fail(409, { error: m.shop_admin_err_sync_off() });
    }
    const fd = await request.formData();
    const result = await updateFromSource(
      {
        env,
        content: locals.content,
        background: (p) => background(platform, p),
      },
      connector,
      params.id,
      {
        content: fd.get("copy_content") === "on",
        images: fd.get("copy_images") === "on",
      },
    );
    await logAudit(env.DB, locals.user.id, "product.updated", params.id, {
      change: "synced from Tonbab",
      ...result,
    });
    return { success: true, message: "Updated from Tonbab", synced: result };
  },

  /** Per-product "keep title/description in sync" (inherit = store default). */
  setTitleSync: async ({ request, locals, platform, params }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "editor"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const raw = String((await request.formData()).get("title_sync") ?? "");
    const value = raw === "on" ? true : raw === "off" ? false : null;
    await setTitleSyncOverride(env.DB, params.id, value);
    await logAudit(env.DB, locals.user.id, "product.updated", params.id, {
      change: "title sync",
      value,
    });
    return { success: true, message: "Saved" };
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
