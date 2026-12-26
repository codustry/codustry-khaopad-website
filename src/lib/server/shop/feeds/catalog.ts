/**
 * Product feed catalog: one format-neutral row per purchasable variant.
 *
 * Every channel feed (Google Merchant XML, Meta CSV/XML, TikTok CSV,
 * OpenAI JSONL) renders from the rows this module builds, so the
 * business rules live in one place:
 *
 * - **One item per active variant** of every active product. Products
 *   with more than one variant carry `itemGroupId` (the product id) and
 *   a landing URL that preselects the variant (`?variant=<sku>`).
 * - **Out-of-stock variants are listed** as `out_of_stock`, never
 *   dropped, so Merchant Center keeps the item's history and reviews.
 *   Availability follows the cart's own rules: untracked inventory,
 *   "continue selling when out of stock" and a missing inventory row
 *   are unlimited; bundles are limited by their scarcest component.
 * - **Sale price**: when `compare_at` is above the price, the feed's
 *   regular price is the compare-at and `salePrice` is the charged
 *   price. There is no scheduled-sale data in the engine yet, so no
 *   effective dates are emitted.
 * - **Tax**: Google and Meta expect tax-inclusive prices outside the
 *   US. When the store charges tax on top (`pricesIncludeTax: false`)
 *   the feed adds the target country's rate to taxable variants, so the
 *   listed price matches what checkout charges.
 * - **Shipping**: the cheapest method the store's own shipping table
 *   quotes for a one-unit order of that variant to the target country.
 * - **Identifiers**: `gtin` from the variant barcode when it is a valid
 *   GTIN-8/12/13/14 (check digit verified); otherwise the SKU is sent
 *   as `mpn` (when the item has a brand). Brand is the product vendor,
 *   falling back to the site name for single-brand stores.
 *
 * Every `IN (...)` query is chunked: D1 binds at most 100 parameters.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray } from "drizzle-orm";
import type { Locale } from "$lib/server/content/types";
import {
  shopBundleComponents,
  shopInventoryItems,
  shopInventoryLevels,
  shopProductLocalizations,
  shopProductOptionValues,
  shopProductOptions,
  shopProductVariantOptions,
  shopProductVariants,
  shopProducts,
} from "$plugins/shop/schema";
import { bundleAvailability, chunk } from "$plugins/shop/bundles";
import { loadShippingConfig, quoteFromConfig } from "$plugins/shop/shipping";
import { resolveTaxRate } from "$plugins/shop/tax";
import { markdownToPlainText } from "./text";
import { catalogItemId } from "$lib/marketing/pixels";

export type FeedAvailability = "in_stock" | "out_of_stock";

export type FeedItem = {
  /** Stable per variant: the SKU when set, else the variant id. */
  id: string;
  variantId: string;
  productId: string;
  /** Product id when the product has more than one variant. */
  itemGroupId: string | null;
  title: string;
  /** Plain text (Markdown stripped), at most 5000 characters. */
  description: string;
  link: string;
  imageLink: string | null;
  additionalImageLinks: string[];
  availability: FeedAvailability;
  /** Regular price in satang (the compare-at when on sale). */
  priceSatang: number;
  /** Charged price in satang when below the regular price. */
  salePriceSatang: number | null;
  currency: string;
  brand: string | null;
  gtin: string | null;
  mpn: string | null;
  productType: string | null;
  condition: "new";
  /** Option name → value, e.g. { Size: "50 ml" }. */
  options: Record<string, string>;
  color: string | null;
  size: string | null;
  material: string | null;
  weightGrams: number | null;
  shipping: {
    country: string;
    service: string;
    priceSatang: number;
  } | null;
};

export type FeedCatalog = {
  siteName: string;
  origin: string;
  locale: Locale;
  country: string;
  currency: string;
  items: FeedItem[];
};

export type LoadFeedCatalogInput = {
  origin: string;
  locale: Locale;
  /** ISO 3166-1 alpha-2 target country, uppercase. */
  country: string;
  siteName: string;
  /** Fallback copy when the requested locale has no localization. */
  fallbackLocale?: Locale;
};

const CURRENCY = "THB";
const MAX_ADDITIONAL_IMAGES = 10;

const COLOR_OPTION = /^(colou?rs?|สี)$/i;
const SIZE_OPTION = /^(sizes?|ขนาด|ไซส์)$/i;
const MATERIAL_OPTION = /^(materials?|วัสดุ)$/i;

/** True when `code` is a GTIN-8/12/13/14 with a valid check digit. */
export function isValidGtin(code: string | null | undefined): boolean {
  if (!code || !/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const digits = code.split("").map(Number);
  const check = digits.pop()!;
  let sum = 0;
  // Weights alternate 3,1,3… from the rightmost data digit.
  for (let i = digits.length - 1, w = 3; i >= 0; i--, w = w === 3 ? 1 : 3) {
    sum += digits[i] * w;
  }
  return (10 - (sum % 10)) % 10 === check;
}

async function chunkedSelect<T>(
  ids: string[],
  run: (part: string[]) => Promise<T[]>,
): Promise<T[]> {
  const out: T[] = [];
  for (const part of chunk(ids)) out.push(...(await run(part)));
  return out;
}

export async function loadFeedCatalog(
  d1: D1Database,
  input: LoadFeedCatalogInput,
): Promise<FeedCatalog> {
  const db = drizzle(d1);
  const { origin, locale, country, siteName } = input;
  const fallbackLocale = input.fallbackLocale ?? "en";
  const base: FeedCatalog = {
    siteName,
    origin,
    locale,
    country,
    currency: CURRENCY,
    items: [],
  };

  const products = await db
    .select()
    .from(shopProducts)
    .where(eq(shopProducts.status, "active"))
    .all();
  if (products.length === 0) return base;
  const productIds = products.map((p) => p.id);

  const variants = await chunkedSelect(productIds, (part) =>
    db
      .select()
      .from(shopProductVariants)
      .where(
        and(
          inArray(shopProductVariants.productId, part),
          eq(shopProductVariants.status, "active"),
        ),
      )
      .all(),
  );
  if (variants.length === 0) return base;
  const variantIds = variants.map((v) => v.id);

  const locales = await chunkedSelect(productIds, (part) =>
    db
      .select()
      .from(shopProductLocalizations)
      .where(inArray(shopProductLocalizations.productId, part))
      .all(),
  );
  const locByProduct = new Map<string, Map<string, (typeof locales)[0]>>();
  for (const l of locales) {
    const m = locByProduct.get(l.productId) ?? new Map();
    m.set(l.locale, l);
    locByProduct.set(l.productId, m);
  }

  // Option values per variant (name → value).
  const variantOptionRows = await chunkedSelect(variantIds, (part) =>
    db
      .select({
        variantId: shopProductVariantOptions.variantId,
        name: shopProductOptions.name,
        position: shopProductOptions.position,
        value: shopProductOptionValues.value,
      })
      .from(shopProductVariantOptions)
      .innerJoin(
        shopProductOptionValues,
        eq(shopProductVariantOptions.optionValueId, shopProductOptionValues.id),
      )
      .innerJoin(
        shopProductOptions,
        eq(shopProductOptionValues.optionId, shopProductOptions.id),
      )
      .where(inArray(shopProductVariantOptions.variantId, part))
      .all(),
  );
  const optionsByVariant = new Map<
    string,
    { name: string; position: number; value: string }[]
  >();
  for (const r of variantOptionRows) {
    const arr = optionsByVariant.get(r.variantId) ?? [];
    arr.push(r);
    optionsByVariant.set(r.variantId, arr);
  }

  // Bundle components, then stock for every variant we need to judge.
  const components = await chunkedSelect(variantIds, (part) =>
    db
      .select()
      .from(shopBundleComponents)
      .where(inArray(shopBundleComponents.bundleVariantId, part))
      .all(),
  );
  const componentsByBundle = new Map<string, typeof components>();
  for (const c of components) {
    const arr = componentsByBundle.get(c.bundleVariantId) ?? [];
    arr.push(c);
    componentsByBundle.set(c.bundleVariantId, arr);
  }
  const stockIds = [
    ...new Set([...variantIds, ...components.map((c) => c.componentVariantId)]),
  ];
  const stock = await loadStock(db, stockIds);

  const shippingConfig = await loadShippingConfig(d1);
  const tax = await resolveTaxRate(d1, { countryCode: country });
  const addTax =
    tax.enabled && !tax.pricesIncludeTax && tax.ratePct > 0 && country !== "US";
  const gross = (satang: number, taxable: boolean) =>
    addTax && taxable ? Math.round(satang * (1 + tax.ratePct / 100)) : satang;

  const variantsByProduct = new Map<string, typeof variants>();
  for (const v of variants) {
    const arr = variantsByProduct.get(v.productId) ?? [];
    arr.push(v);
    variantsByProduct.set(v.productId, arr);
  }

  const mediaUrl = (id: string) =>
    `${origin}/api/media/${encodeURIComponent(id)}`;
  const items: FeedItem[] = [];

  for (const product of products) {
    const prodVariants = (variantsByProduct.get(product.id) ?? []).sort(
      (a, b) => a.position - b.position,
    );
    if (prodVariants.length === 0) continue;
    const multi = prodVariants.length > 1;

    const locs = locByProduct.get(product.id);
    const loc = locs?.get(locale) ?? locs?.get(fallbackLocale) ?? null;
    const productTitle = loc?.title?.trim() || product.slug;
    const description =
      markdownToPlainText(loc?.descriptionMarkdown ?? "").slice(0, 5000) ||
      productTitle;
    const brand = product.vendor?.trim() || siteName.trim() || null;
    const productLink = `${origin}/${locale}/products/${product.slug}`;

    // Every image this product owns, featured first.
    const productImages: string[] = [];
    if (product.featuredMediaId) productImages.push(product.featuredMediaId);
    for (const v of prodVariants) {
      if (v.mediaId && !productImages.includes(v.mediaId)) {
        productImages.push(v.mediaId);
      }
    }

    for (const v of prodVariants) {
      if (!Number.isFinite(v.priceSatang) || v.priceSatang <= 0) continue;

      const opts = (optionsByVariant.get(v.id) ?? []).sort(
        (a, b) => a.position - b.position,
      );
      const options: Record<string, string> = {};
      for (const o of opts) options[o.name] = o.value;
      const pick = (re: RegExp) =>
        opts.find((o) => re.test(o.name.trim()))?.value ?? null;

      const title = (
        multi && v.titleCached
          ? `${productTitle} - ${v.titleCached}`
          : productTitle
      ).slice(0, 150);

      const link =
        multi && v.sku
          ? `${productLink}?variant=${encodeURIComponent(v.sku)}`
          : productLink;

      const primary = v.mediaId ?? product.featuredMediaId ?? null;
      const additional = productImages
        .filter((id) => id !== primary)
        .slice(0, MAX_ADDITIONAL_IMAGES)
        .map(mediaUrl);

      const bundle = componentsByBundle.get(v.id);
      let available: number | null;
      if (product.isBundle && !bundle?.length) {
        // A bundle with no parts picked cannot be sold (bundles.ts).
        available = 0;
      } else if (bundle && bundle.length > 0) {
        const r = bundleAvailability(
          bundle.map((c) => ({
            componentVariantId: c.componentVariantId,
            quantity: c.quantity,
            available: stock.has(c.componentVariantId)
              ? stock.get(c.componentVariantId)!
              : null,
          })),
        );
        available = r.available === Infinity ? null : r.available;
      } else {
        available = stock.has(v.id) ? stock.get(v.id)! : null;
      }
      const availability: FeedAvailability =
        available === null || available > 0 ? "in_stock" : "out_of_stock";

      const charged = gross(v.priceSatang, v.taxable);
      const compareAt =
        v.compareAtSatang != null && v.compareAtSatang > v.priceSatang
          ? gross(v.compareAtSatang, v.taxable)
          : null;

      let shipping: FeedItem["shipping"] = null;
      if (v.requiresShipping) {
        const [cheapest] = quoteFromConfig(shippingConfig, {
          countryCode: country,
          totalWeightGrams: v.weightGrams ?? 0,
          subtotalSatang: v.priceSatang,
        });
        if (cheapest) {
          shipping = {
            country,
            service: cheapest.name,
            priceSatang: cheapest.amountSatang,
          };
        }
      }

      const barcode = v.barcode?.replace(/[\s-]/g, "") ?? null;
      const gtin = isValidGtin(barcode) ? barcode : null;

      items.push({
        id: catalogItemId(v),
        variantId: v.id,
        productId: product.id,
        itemGroupId: multi ? product.id : null,
        title,
        description,
        link,
        imageLink: primary ? mediaUrl(primary) : null,
        additionalImageLinks: additional,
        availability,
        priceSatang: compareAt ?? charged,
        salePriceSatang: compareAt != null ? charged : null,
        currency: CURRENCY,
        brand,
        gtin,
        mpn: !gtin && brand && v.sku ? v.sku : null,
        productType: product.productType?.trim() || null,
        condition: "new",
        options,
        color: pick(COLOR_OPTION),
        size: pick(SIZE_OPTION),
        material: pick(MATERIAL_OPTION),
        weightGrams: v.weightGrams ?? null,
        shipping,
      });
    }
  }

  return { ...base, items };
}

/**
 * Available units per variant at the default location, or null for
 * "unlimited" (untracked, continue-selling, or no inventory row/level)
 * — the rules the cart applies (componentStockMap in bundles.ts).
 * Variants absent from the map have no inventory row (unlimited).
 */
async function loadStock(
  db: ReturnType<typeof drizzle>,
  variantIds: string[],
): Promise<Map<string, number | null>> {
  const items = await chunkedSelect(variantIds, (part) =>
    db
      .select()
      .from(shopInventoryItems)
      .where(inArray(shopInventoryItems.variantId, part))
      .all(),
  );
  const levels = await chunkedSelect(
    items.map((i) => i.id),
    (part) =>
      db
        .select()
        .from(shopInventoryLevels)
        .where(
          and(
            inArray(shopInventoryLevels.itemId, part),
            eq(shopInventoryLevels.locationId, "default"),
          ),
        )
        .all(),
  );
  const byItem = new Map(levels.map((l) => [l.itemId, l]));
  const out = new Map<string, number | null>();
  for (const i of items) {
    const level = byItem.get(i.id);
    if (!i.tracked || i.continueSellingWhenOutOfStock || !level) {
      out.set(i.variantId, null);
    } else {
      out.set(i.variantId, Math.max(0, level.onHand - level.reserved));
    }
  }
  return out;
}
