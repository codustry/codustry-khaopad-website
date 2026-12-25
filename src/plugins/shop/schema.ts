/**
 * Schema for @khaopad/plugin-shop.
 *
 * 7 core catalog tables + 2 collection tables + 1 inventory reservation
 * ledger (deferred to v3.2 but the table lives here to keep migration
 * numbering simple). Table naming convention: all shop tables prefix
 * with `shop_` so `SELECT * FROM sqlite_master` stays legible and
 * cross-plugin collisions are impossible.
 *
 * Design decisions from the design-review pass (issue #56):
 *
 *   1. **SKU is UNIQUE** on shop_product_variants (nullable-unique —
 *      SQLite allows multiple NULLs; real values must be unique).
 *      Retrofitting SKU uniqueness after duplicates land is painful,
 *      so we lock it down at day one.
 *
 *   2. **Variant status enum** ('active' | 'archived'). Never hard-
 *      delete a variant — cart/order rows can still reference an
 *      archived variant. Archived variants stay hidden from admin
 *      lists + public storefronts but remain queryable for historical
 *      orders.
 *
 *   3. **Localizations in side table** (shop_product_localizations)
 *      mirrors the article/category/tag convention. Slug is shared
 *      across locales (Khao Pad convention). English localization is
 *      required for slug derivation — enforced in the createProduct()
 *      service layer, not the schema.
 *
 *   4. **Price and money in INTEGER satang** (100 satang = 1 baht).
 *      Never float. Every monetary column names its unit explicitly
 *      (priceSatang, compareAtSatang, costSatang, weightGrams). This
 *      applies to shipping and taxes in v3.2 too — no surprises.
 *
 *   5. **Inventory 3-state model**: onHand + reserved stored,
 *      available = onHand - reserved is COMPUTED (never stored).
 *      Concurrent-purchase safety via
 *        UPDATE ... SET reserved = reserved + qty WHERE (on_hand - reserved) >= qty
 *      + reject-not-retry on the losing side. Details in the ADR.
 *
 *   6. **Multi-warehouse-ready but single-location for v3.x**.
 *      shop_inventory_levels has (item_id, location_id) composite PK
 *      so v4 multi-warehouse ships without a rebuild — location_id
 *      is always 'default' for now.
 *
 *   7. **Cached variant title** ("Red / M") stored on the variant row.
 *      Recomputed and batched (single db.batch()) when an option value
 *      is edited. Storefront rendering doesn't pay for N joins.
 *
 *   8. **Order line-item snapshots** (title, sku, price at time of
 *      purchase) ship in v3.2's shop_order_items — this file plants
 *      the flag but the table is added in the v3.2 sub-PR to keep the
 *      2b diff manageable.
 *
 *   9. **Collections** are both manual (curated product list) and
 *      rules-based (query filter). shop_collection_products handles
 *      the manual case; the rules JSON on shop_collections handles
 *      smart collections. Deferring the rules-engine to a follow-up
 *      sub-PR — schema is here, code isn't yet.
 *
 *  10. **Media refs are bare text columns**, matching the core media
 *      pattern. No FK to `media.id` because R2 blobs can outlive
 *      product rows and vice versa; the media service handles orphan
 *      cleanup independently.
 */
import {
  index,
  integer,
  primaryKey,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// ─── Products ───────────────────────────────────────────────

export const shopProducts = sqliteTable(
  "shop_products",
  {
    id: text("id").primaryKey(),
    slug: text("slug").notNull().unique(),
    status: text("status", { enum: ["draft", "active", "archived"] })
      .notNull()
      .default("draft"),
    vendor: text("vendor"),
    productType: text("product_type"),
    // v4.1 D7 (#165): this product's variants are fixed bundles — each
    // has rows in shop_bundle_components naming the component variants
    // it draws stock from. The bundle's own price_satang stands; it is
    // never the sum of its components.
    isBundle: integer("is_bundle", { mode: "boolean" })
      .notNull()
      .default(false),
    tags: text("tags"), // JSON string array
    featuredMediaId: text("featured_media_id"),
    // Legacy, non-localized overrides. Superseded by the per-locale
    // columns on shop_product_localizations (0051); still read as the
    // English fallback.
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
    // 0051: hide this product from search engines (noindex,follow).
    noindex: integer("noindex", { mode: "boolean" }).notNull().default(false),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    publishedAt: text("published_at"),
  },
  (t) => ({
    statusIdx: uniqueIndex("shop_products_status_slug_idx").on(
      t.status,
      t.slug,
    ),
  }),
);

export const shopProductLocalizations = sqliteTable(
  "shop_product_localizations",
  {
    productId: text("product_id")
      .notNull()
      .references(() => shopProducts.id, { onDelete: "cascade" }),
    locale: text("locale").notNull(),
    title: text("title").notNull(),
    descriptionMarkdown: text("description_markdown"),
    // 0051: per-locale search-listing overrides. NULL = fall back to
    // the title / description (English also to the legacy product-level
    // columns).
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.productId, t.locale] }),
  }),
);

// ─── Product gallery (0057) ─────────────────────────────────

/**
 * Ordered gallery images for a product. `position` 0 is the first image
 * and is mirrored into `shop_products.featured_media_id` by the service,
 * so readers of the featured column need not know about this table.
 * `alt` overrides the media library's alt text for this product.
 */
export const shopProductMedia = sqliteTable(
  "shop_product_media",
  {
    productId: text("product_id")
      .notNull()
      .references(() => shopProducts.id, { onDelete: "cascade" }),
    mediaId: text("media_id").notNull(),
    position: integer("position").notNull().default(0),
    alt: text("alt"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.productId, t.mediaId] }),
    positionIdx: index("shop_product_media_product_position_idx").on(
      t.productId,
      t.position,
    ),
  }),
);

// ─── Product options + values ───────────────────────────────

export const shopProductOptions = sqliteTable("shop_product_options", {
  id: text("id").primaryKey(),
  productId: text("product_id")
    .notNull()
    .references(() => shopProducts.id, { onDelete: "cascade" }),
  name: text("name").notNull(), // 'Size', 'Color'
  position: integer("position").notNull(), // 1..3 (Shopify convention: max 3 option axes)
});

export const shopProductOptionValues = sqliteTable(
  "shop_product_option_values",
  {
    id: text("id").primaryKey(),
    optionId: text("option_id")
      .notNull()
      .references(() => shopProductOptions.id, { onDelete: "cascade" }),
    value: text("value").notNull(), // 'M', 'Red'
    sortOrder: integer("sort_order").notNull().default(0),
    swatchHex: text("swatch_hex"), // optional color swatch (only meaningful for colour-ish options)
  },
);

// ─── Variants ───────────────────────────────────────────────

export const shopProductVariants = sqliteTable("shop_product_variants", {
  id: text("id").primaryKey(),
  productId: text("product_id")
    .notNull()
    .references(() => shopProducts.id, { onDelete: "cascade" }),
  // Must-fix: SKU is UNIQUE (nullable — SQLite allows multiple NULLs,
  // real values must be unique). Retrofitting uniqueness after
  // duplicates land is painful; lock it down day one.
  sku: text("sku").unique(),
  barcode: text("barcode"),
  // Must-fix: variant status — never hard-delete. Cart/order rows
  // can still reference an archived variant.
  status: text("status", { enum: ["active", "archived"] })
    .notNull()
    .default("active"),
  // Cached derived title ("Red / M"). Refreshed via db.batch() when
  // option values are edited; storefront rendering never pays for
  // the join across variant_options → option_values → options.
  titleCached: text("title_cached").notNull(),
  priceSatang: integer("price_satang").notNull(),
  compareAtSatang: integer("compare_at_satang"), // strike-through / MSRP
  weightGrams: integer("weight_grams"),
  requiresShipping: integer("requires_shipping", { mode: "boolean" })
    .notNull()
    .default(true),
  taxable: integer("taxable", { mode: "boolean" }).notNull().default(true),
  position: integer("position").notNull().default(1),
  mediaId: text("media_id"), // variant-specific media override
});

export const shopProductVariantOptions = sqliteTable(
  "shop_product_variant_options",
  {
    variantId: text("variant_id")
      .notNull()
      .references(() => shopProductVariants.id, { onDelete: "cascade" }),
    optionValueId: text("option_value_id")
      .notNull()
      .references(() => shopProductOptionValues.id, { onDelete: "cascade" }),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.variantId, t.optionValueId] }),
  }),
);

// ─── Inventory ──────────────────────────────────────────────

export const shopInventoryItems = sqliteTable("shop_inventory_items", {
  id: text("id").primaryKey(),
  variantId: text("variant_id")
    .notNull()
    .unique()
    .references(() => shopProductVariants.id, { onDelete: "cascade" }),
  tracked: integer("tracked", { mode: "boolean" }).notNull().default(true),
  // costSatang is never shown to customers — for margin reporting only.
  costSatang: integer("cost_satang"),
  // Overselling policy — pre-orders + made-to-order need this to stay true.
  continueSellingWhenOutOfStock: integer("continue_selling_when_out_of_stock", {
    mode: "boolean",
  })
    .notNull()
    .default(false),
});

export const shopInventoryLevels = sqliteTable(
  "shop_inventory_levels",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => shopInventoryItems.id, { onDelete: "cascade" }),
    // Single-location for v3.x. Column exists so v4 multi-warehouse
    // ships without a table rebuild — always 'default' for now.
    locationId: text("location_id").notNull().default("default"),
    onHand: integer("on_hand").notNull().default(0),
    // available = onHand - reserved is COMPUTED at query time.
    // Never stored — reserved is the mutable counter for pending carts.
    reserved: integer("reserved").notNull().default(0),
    // Bumped by database triggers on every INSERT and every change to
    // on_hand/reserved (migration 0044), so all the existing raw-SQL
    // stock paths keep it current without touching each one. Drives the
    // Admin API's `updated_since` on /inventory.
    updatedAt: text("updated_at"),
    // Newest `observed_at` applied by an external stock master through
    // PUT /api/v1/admin/inventory/{sku}; older observations are ignored
    // (last writer by observed_at wins).
    observedAt: text("observed_at"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.itemId, t.locationId] }),
    updatedIdx: index("shop_inventory_levels_updated_at_idx").on(t.updatedAt),
  }),
);

// ─── Bundles (v4.1 D7, #165) ────────────────────────────────

/**
 * Component list for a fixed bundle: one row per (bundle variant →
 * component variant), with how many of the component one bundle
 * contains.
 *
 * The bundle variant itself has NO inventory rows. Its purchasable
 * quantity is derived — `min(floor(component.available / quantity))`
 * across components (bundleAvailability() in bundles.ts) — because a
 * stored bundle on-hand would be a second source of truth that drifts
 * from its components the first time one is sold separately or rung
 * up at the POS.
 *
 * Selling one bundle reserves/commits/releases `bundleQty × quantity`
 * of EACH component through the same oversell-safe CAS every other
 * sale uses (expandVariantForInventory() in bundles.ts). There is no
 * separate bundle inventory path.
 *
 * A component variant must NOT itself belong to a bundle product —
 * enforced in the service layer, pinned by a test. One level deep by
 * construction means expansion always terminates.
 */
export const shopBundleComponents = sqliteTable(
  "shop_bundle_components",
  {
    bundleVariantId: text("bundle_variant_id")
      .notNull()
      .references(() => shopProductVariants.id, { onDelete: "cascade" }),
    // RESTRICT (matching shop_order_items.variant_id): a component a
    // live bundle depends on must not vanish underneath it.
    componentVariantId: text("component_variant_id")
      .notNull()
      .references(() => shopProductVariants.id, { onDelete: "restrict" }),
    // How many of this component one bundle contains. Always >= 1.
    quantity: integer("quantity").notNull().default(1),
    position: integer("position").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.bundleVariantId, t.componentVariantId] }),
    componentIdx: index("shop_bundle_components_component_idx").on(
      t.componentVariantId,
    ),
  }),
);

// ─── Collections ────────────────────────────────────────────

export const shopCollections = sqliteTable("shop_collections", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  status: text("status", { enum: ["draft", "active", "archived"] })
    .notNull()
    .default("draft"),
  kind: text("kind", { enum: ["manual", "smart"] })
    .notNull()
    .default("manual"),
  // Smart-collection rules: JSON blob evaluated by the query engine
  // when kind='smart'. Ignored when kind='manual'. Rules engine
  // itself ships in a follow-up sub-PR.
  rulesJson: text("rules_json"),
  featuredMediaId: text("featured_media_id"),
  seoTitle: text("seo_title"),
  seoDescription: text("seo_description"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
  publishedAt: text("published_at"),
});

export const shopCollectionLocalizations = sqliteTable(
  "shop_collection_localizations",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => shopCollections.id, { onDelete: "cascade" }),
    locale: text("locale").notNull(),
    title: text("title").notNull(),
    descriptionMarkdown: text("description_markdown"),
    // 0051: per-locale search-listing overrides (see products above).
    seoTitle: text("seo_title"),
    seoDescription: text("seo_description"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.collectionId, t.locale] }),
  }),
);

export const shopCollectionProducts = sqliteTable(
  "shop_collection_products",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => shopCollections.id, { onDelete: "cascade" }),
    productId: text("product_id")
      .notNull()
      .references(() => shopProducts.id, { onDelete: "cascade" }),
    position: integer("position").notNull().default(0),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.collectionId, t.productId] }),
  }),
);

// ─── Type exports ───────────────────────────────────────────

export type ShopProduct = typeof shopProducts.$inferSelect;
export type ShopProductLocalization =
  typeof shopProductLocalizations.$inferSelect;
export type ShopProductOption = typeof shopProductOptions.$inferSelect;
export type ShopProductOptionValue =
  typeof shopProductOptionValues.$inferSelect;
export type ShopProductVariant = typeof shopProductVariants.$inferSelect;
export type ShopInventoryItem = typeof shopInventoryItems.$inferSelect;
export type ShopInventoryLevel = typeof shopInventoryLevels.$inferSelect;
export type ShopCollection = typeof shopCollections.$inferSelect;
export type ShopBundleComponent = typeof shopBundleComponents.$inferSelect;
export type ShopProductMedia = typeof shopProductMedia.$inferSelect;

/**
 * Locale is free text (validated at write time against
 * SUPPORTED_LOCALES env var, matching the core convention). Not an
 * enum, so plugins that add locales don't need a schema change.
 */
export type ShopLocale = string;
