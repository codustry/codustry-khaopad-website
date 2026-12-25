/**
 * Product sync: field-level ownership (contracts/connectors/product-sync.md §2).
 *
 * Every product field has exactly one owner, and data only flows from
 * the owner to the other side, so the two systems never fight over the
 * same field:
 *
 * - Tonbab owns SKU, barcode, variants/options, weight, cost, brand
 *   (vendor), stock (via `PUT /inventory`, unchanged) and, while the
 *   store's `priceOwner` is `tonbab` (the default), the regular price.
 * - Khao Pad owns web title/description, SEO, images/gallery,
 *   collections, publish status, compare-at ("was") price and
 *   promotions. Tonbab reads them through `GET /products`. The variant
 *   price is what the customer pays, so while Tonbab owns it a sale on a
 *   synced product is a promotion/automatic discount, not a lower price
 *   (contracts/connectors/product-sync.md §1).
 * - Tonbab's name/description seed a new product once. They keep
 *   flowing only while "keep title/description in sync" is on for that
 *   product (store default `syncTitleDescription`, per-product override).
 *
 * `planProductWrites` is pure: it turns one validated snapshot plus the
 * current Khao Pad state into the writes the engine may make. Anything
 * Khao Pad owns is never in the plan, whatever the snapshot carries.
 */
import type { ProductSyncItem, ProductSyncVariant } from "./contract";

export type PriceOwner = "tonbab" | "khaopad";

export type ProductSyncSettings = {
  /** Who owns the regular selling price. Default `tonbab`. */
  priceOwner: PriceOwner;
  /** Store default for "keep title/description in sync". Default off. */
  syncTitleDescription: boolean;
  /** Hide (unpublish) a product when Tonbab archives it. Default on. */
  hideWhenArchivedInTonbab: boolean;
  /** Create a draft when Tonbab marks a new product "sell online". Default on. */
  autoCreateDrafts: boolean;
};

export const DEFAULT_PRODUCT_SYNC_SETTINGS: ProductSyncSettings = {
  priceOwner: "tonbab",
  syncTitleDescription: false,
  hideWhenArchivedInTonbab: true,
  autoCreateDrafts: true,
};

export const PRODUCT_SYNC_SETTINGS_KEY = "connectors.tonbab.product_sync";

export function normalizeSettings(raw: unknown): ProductSyncSettings {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const d = DEFAULT_PRODUCT_SYNC_SETTINGS;
  return {
    priceOwner: r.priceOwner === "khaopad" ? "khaopad" : d.priceOwner,
    syncTitleDescription:
      typeof r.syncTitleDescription === "boolean"
        ? r.syncTitleDescription
        : d.syncTitleDescription,
    hideWhenArchivedInTonbab:
      typeof r.hideWhenArchivedInTonbab === "boolean"
        ? r.hideWhenArchivedInTonbab
        : d.hideWhenArchivedInTonbab,
    autoCreateDrafts:
      typeof r.autoCreateDrafts === "boolean"
        ? r.autoCreateDrafts
        : d.autoCreateDrafts,
  };
}

export type SyncedField =
  | "sku"
  | "barcode"
  | "variants"
  | "weight"
  | "cost"
  | "vendor"
  | "stock"
  | "price"
  | "title"
  | "description";

/**
 * The fields Tonbab writes on a linked product, given the store settings
 * and the product's own title/description flag. The editor locks exactly
 * these; everything else is Khao Pad's.
 */
export function tonbabOwnedFields(
  settings: ProductSyncSettings,
  syncTitleDescription: boolean,
): SyncedField[] {
  const out: SyncedField[] = [
    "sku",
    "barcode",
    "variants",
    "weight",
    "cost",
    "vendor",
    "stock",
  ];
  if (settings.priceOwner === "tonbab") out.push("price");
  if (syncTitleDescription) out.push("title", "description");
  return out;
}

/** Fields Khao Pad always owns (documented; never in a plan). */
export const KHAOPAD_OWNED_FIELDS = [
  "seo",
  "images",
  "collections",
  "status",
  "compare_at_price",
  "promotions",
  "slug",
] as const;

export function effectiveTitleSync(
  settings: ProductSyncSettings,
  override: boolean | null | undefined,
): boolean {
  return override ?? settings.syncTitleDescription;
}

export type CurrentVariant = {
  id: string;
  sku: string | null;
  barcode: string | null;
  priceSatang: number;
  weightGrams: number | null;
  costSatang: number | null;
  status: "active" | "archived";
  /** Tonbab variant id this variant is linked to, if any. */
  externalVariantId: string | null;
};

export type CurrentProduct = {
  vendor: string | null;
  localizations: Record<
    string,
    { title: string; descriptionMarkdown: string | null }
  >;
  variants: CurrentVariant[];
  /** Store tax setting: are Khao Pad prices VAT-inclusive? */
  pricesIncludeTax: boolean;
  /** The product is hidden because Tonbab archived it. */
  hiddenBySource: boolean;
};

export type VariantUpdate = {
  variantId: string;
  externalVariantId: string;
  sku?: string;
  barcode?: string | null;
  priceSatang?: number;
  weightGrams?: number | null;
  costSatang?: number | null;
};

export type ProductPlan = {
  vendor?: string | null;
  localizations: Record<
    string,
    { title?: string; descriptionMarkdown?: string | null }
  >;
  variantUpdates: VariantUpdate[];
  /** Variants Tonbab has that the product lacks (to be added). */
  newVariants: ProductSyncVariant[];
  /** Linked variants Tonbab no longer sends: flagged, never deleted. */
  missingVariantIds: string[];
  /** `hide`: unpublish (draft) and flag. `available_again`: clear the flag only. */
  visibility: "hide" | "available_again" | "none";
  warnings: string[];
};

/**
 * Plan the writes for one snapshot against a linked product.
 *
 * `sources` is how many Tonbab products feed this Khao Pad product (one
 * Tonbab SKU per variant is common, since Tonbab has one row per SKU).
 * Product-level text is only synced when a single source feeds it.
 */
export function planProductWrites(input: {
  item: ProductSyncItem;
  settings: ProductSyncSettings;
  titleSyncOverride: boolean | null;
  sources: number;
  current: CurrentProduct;
}): ProductPlan {
  const { item, settings, current } = input;
  const plan: ProductPlan = {
    localizations: {},
    variantUpdates: [],
    newVariants: [],
    missingVariantIds: [],
    visibility: "none",
    warnings: [],
  };

  const offWeb = item.status !== "active" || !item.sell_online;
  if (offWeb && settings.hideWhenArchivedInTonbab && !current.hiddenBySource) {
    plan.visibility = "hide";
  } else if (!offWeb && current.hiddenBySource) {
    plan.visibility = "available_again";
  }
  if (item.status === "deleted") return plan;

  // Vendor: Tonbab-owned.
  if (item.brand !== null && item.brand !== current.vendor) {
    plan.vendor = item.brand;
  }

  // Title/description: only when opted in, and only from a single source.
  if (effectiveTitleSync(settings, input.titleSyncOverride)) {
    if (input.sources > 1) {
      plan.warnings.push("title_sync_needs_single_source");
    } else {
      for (const locale of ["en", "th"] as const) {
        const title = item.name[locale];
        const desc = item.description[locale];
        const cur = current.localizations[locale];
        const patch: { title?: string; descriptionMarkdown?: string | null } =
          {};
        if (title && title !== cur?.title) patch.title = title;
        if (desc != null && desc !== (cur?.descriptionMarkdown ?? null)) {
          patch.descriptionMarkdown = desc;
        }
        if (Object.keys(patch).length) plan.localizations[locale] = patch;
      }
    }
  }

  // Price: Tonbab-owned only while priceOwner = tonbab, and only when the
  // VAT basis matches the store's (never silently add or drop 7%).
  let applyPrice = settings.priceOwner === "tonbab";
  if (applyPrice && item.price_includes_vat !== current.pricesIncludeTax) {
    applyPrice = false;
    plan.warnings.push("price_vat_mode_mismatch");
  }

  const byExternal = new Map(
    current.variants
      .filter((v) => v.externalVariantId)
      .map((v) => [v.externalVariantId as string, v]),
  );
  const bySku = new Map(
    current.variants.filter((v) => v.sku).map((v) => [v.sku as string, v]),
  );
  const matched = new Set<string>();
  for (const sv of item.variants) {
    const cur = byExternal.get(sv.tonbab_variant_id) ?? bySku.get(sv.sku);
    if (!cur) {
      plan.newVariants.push(sv);
      continue;
    }
    matched.add(cur.id);
    const u: VariantUpdate = {
      variantId: cur.id,
      externalVariantId: sv.tonbab_variant_id,
    };
    if (sv.sku !== cur.sku) u.sku = sv.sku;
    if (sv.barcode !== cur.barcode) u.barcode = sv.barcode;
    if (sv.weight_grams !== cur.weightGrams) u.weightGrams = sv.weight_grams;
    if (sv.cost_satang !== cur.costSatang) u.costSatang = sv.cost_satang;
    if (applyPrice && sv.price_satang !== null) {
      if (sv.price_satang !== cur.priceSatang) u.priceSatang = sv.price_satang;
    }
    if (Object.keys(u).length > 2 || cur.externalVariantId === null) {
      plan.variantUpdates.push(u);
    }
  }
  // Only variants linked to THIS Tonbab product can go missing from it.
  const ownVariantIds = new Set(item.variants.map((v) => v.tonbab_variant_id));
  for (const v of current.variants) {
    if (
      v.externalVariantId &&
      !matched.has(v.id) &&
      input.sources <= 1 &&
      !ownVariantIds.has(v.externalVariantId)
    ) {
      plan.missingVariantIds.push(v.id);
    }
  }
  return plan;
}

/** Seed values for a brand-new draft (creation is the only time content flows). */
export function seedFromSnapshot(item: ProductSyncItem): {
  localizations: Record<
    string,
    { title: string; descriptionMarkdown: string | null }
  >;
  warnings: string[];
} {
  const warnings: string[] = [];
  const th = item.name.th ?? null;
  let en = item.name.en ?? null;
  if (!en) {
    // English is required for a product; fall back to the Thai name and
    // flag it so the merchant adds a proper English title.
    en = th ?? item.variants[0]?.sku ?? item.tonbab_product_id;
    warnings.push("needs_english_title");
  }
  const localizations: Record<
    string,
    { title: string; descriptionMarkdown: string | null }
  > = { en: { title: en, descriptionMarkdown: item.description.en ?? null } };
  if (th) {
    localizations.th = {
      title: th,
      descriptionMarkdown: item.description.th ?? null,
    };
  }
  if (item.variants.some((v) => v.price_satang === null)) {
    warnings.push("no_price");
  }
  return { localizations, warnings };
}
