/**
 * Field-level ownership: one owner per field, data flows owner → other
 * side only. Every rule in contracts/connectors/product-sync.md §2 has a
 * test here, including "a Tonbab write to a Khao Pad-owned field is
 * ignored".
 */
import { describe, expect, it } from "vitest";
import { validateProductSyncItem, type ProductSyncItem } from "./contract";
import {
  DEFAULT_PRODUCT_SYNC_SETTINGS,
  normalizeSettings,
  planProductWrites,
  seedFromSnapshot,
  tonbabOwnedFields,
  type CurrentProduct,
  type ProductSyncSettings,
} from "./ownership";

function item(over: Record<string, unknown> = {}): ProductSyncItem {
  const r = validateProductSyncItem({
    tonbab_product_id: "tp1",
    revision: 2,
    updated_at: "2026-12-25T04:00:00Z",
    sell_online: true,
    status: "active",
    name: { th: "ชื่อใหม่", en: "New name" },
    description: { th: "คำอธิบาย", en: "Description" },
    brand: "Brand B",
    options: [],
    variants: [
      {
        tonbab_variant_id: "tv1",
        sku: "SKU-1",
        barcode: "885",
        option_values: [],
        price_satang: 20000,
        cost_satang: 5000,
        weight_grams: 300,
      },
    ],
    images: [],
    ...over,
  });
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r.item;
}

function current(over: Partial<CurrentProduct> = {}): CurrentProduct {
  return {
    vendor: "Brand A",
    localizations: {
      en: { title: "Web title", descriptionMarkdown: "Web copy" },
      th: { title: "ชื่อเว็บ", descriptionMarkdown: null },
    },
    variants: [
      {
        id: "kv1",
        sku: "SKU-1",
        barcode: null,
        priceSatang: 19000,
        weightGrams: null,
        costSatang: null,
        status: "active",
        externalVariantId: "tv1",
      },
    ],
    pricesIncludeTax: true,
    hiddenBySource: false,
    ...over,
  };
}

const plan = (
  i: ProductSyncItem,
  c: CurrentProduct = current(),
  s: Partial<ProductSyncSettings> = {},
  titleSyncOverride: boolean | null = null,
  sources = 1,
) =>
  planProductWrites({
    item: i,
    current: c,
    settings: { ...DEFAULT_PRODUCT_SYNC_SETTINGS, ...s },
    titleSyncOverride,
    sources,
  });

describe("settings", () => {
  it("defaults: Tonbab owns price, title sync off, hide on archive, auto drafts", () => {
    expect(normalizeSettings(null)).toEqual({
      priceOwner: "tonbab",
      syncTitleDescription: false,
      hideWhenArchivedInTonbab: true,
      autoCreateDrafts: true,
    });
    expect(normalizeSettings({ priceOwner: "nonsense" }).priceOwner).toBe(
      "tonbab",
    );
  });

  it("lists the locked fields for the editor", () => {
    const d = DEFAULT_PRODUCT_SYNC_SETTINGS;
    expect(tonbabOwnedFields(d, false)).toContain("price");
    expect(tonbabOwnedFields(d, false)).not.toContain("title");
    expect(
      tonbabOwnedFields({ ...d, priceOwner: "khaopad" }, false),
    ).not.toContain("price");
    expect(tonbabOwnedFields(d, true)).toEqual(
      expect.arrayContaining(["title", "description"]),
    );
  });
});

describe("Tonbab-owned fields flow to Khao Pad", () => {
  it("SKU, barcode, weight, cost, vendor and (default) price are applied", () => {
    const p = plan(item());
    expect(p.vendor).toBe("Brand B");
    expect(p.variantUpdates).toEqual([
      {
        variantId: "kv1",
        externalVariantId: "tv1",
        barcode: "885",
        weightGrams: 300,
        costSatang: 5000,
        priceSatang: 20000,
      },
    ]);
  });

  it("a SKU renamed in Tonbab follows the variant link", () => {
    const i = item();
    i.variants[0].sku = "SKU-1-NEW";
    expect(plan(i).variantUpdates[0].sku).toBe("SKU-1-NEW");
  });

  it("a variant Tonbab adds is planned as new; one it drops is flagged, not deleted", () => {
    const i = item();
    i.variants.push({ ...i.variants[0], tonbab_variant_id: "tv2", sku: "S2" });
    const c = current();
    c.variants.push({
      ...c.variants[0],
      id: "kv9",
      sku: "OLD",
      externalVariantId: "tv9",
    });
    const p = plan(i, c);
    expect(p.newVariants.map((v) => v.sku)).toEqual(["S2"]);
    expect(p.missingVariantIds).toEqual(["kv9"]);
  });

  it("nothing changes when the snapshot matches", () => {
    const c = current({ vendor: "Brand B" });
    c.variants[0] = {
      ...c.variants[0],
      barcode: "885",
      priceSatang: 20000,
      weightGrams: 300,
      costSatang: 5000,
    };
    const p = plan(item(), c);
    expect(p.vendor).toBeUndefined();
    expect(p.variantUpdates).toEqual([]);
  });
});

describe("price ownership", () => {
  it("priceOwner=khaopad: Tonbab's price is ignored", () => {
    const p = plan(item(), current(), { priceOwner: "khaopad" });
    expect(p.variantUpdates[0]).not.toHaveProperty("priceSatang");
  });

  it("a null Tonbab price never clears the web price", () => {
    const i = item();
    i.variants[0].price_satang = null;
    expect(plan(i).variantUpdates[0]).not.toHaveProperty("priceSatang");
  });

  it("a VAT-basis mismatch is not applied and is reported", () => {
    const p = plan(item({ price_includes_vat: false }));
    expect(p.variantUpdates[0]).not.toHaveProperty("priceSatang");
    expect(p.warnings).toContain("price_vat_mode_mismatch");
  });
});

describe("Khao Pad-owned fields are never written by Tonbab", () => {
  it("title/description are left alone unless opted in", () => {
    expect(plan(item()).localizations).toEqual({});
  });

  it("the per-product flag turns title/description sync on (store default off)", () => {
    const p = plan(item(), current(), {}, true);
    expect(p.localizations.en).toEqual({
      title: "New name",
      descriptionMarkdown: "Description",
    });
    expect(p.localizations.th).toEqual({
      title: "ชื่อใหม่",
      descriptionMarkdown: "คำอธิบาย",
    });
  });

  it("the per-product flag can turn it off when the store default is on", () => {
    const p = plan(item(), current(), { syncTitleDescription: true }, false);
    expect(p.localizations).toEqual({});
  });

  it("title sync needs a single Tonbab source", () => {
    const p = plan(item(), current(), {}, true, 2);
    expect(p.localizations).toEqual({});
    expect(p.warnings).toContain("title_sync_needs_single_source");
  });

  it("compare-at, SEO, collections, status and images in a snapshot produce no writes", () => {
    const i = item({
      seo: { title: "Spam" },
      collections: ["sale"],
      publish_status: "active",
      tags: ["x"],
      images: [{ id: "img", url: "https://cdn.example/a.jpg", position: 0 }],
    });
    i.variants[0] = {
      ...i.variants[0],
      ...({ compare_at_satang: 1 } as object),
    };
    const p = plan(i);
    const keys = JSON.stringify(p);
    for (const banned of [
      "compare",
      "seo",
      "collection",
      "status",
      "images",
      "mediaId",
      "tags",
    ]) {
      expect(keys.toLowerCase()).not.toContain(banned.toLowerCase());
    }
    expect(i.ignored_fields).toEqual([
      "collections",
      "publish_status",
      "seo",
      "tags",
    ]);
  });
});

describe("lifecycle", () => {
  it("archived or no longer sold online → hide (setting on)", () => {
    expect(plan(item({ status: "archived" })).visibility).toBe("hide");
    expect(plan(item({ sell_online: false })).visibility).toBe("hide");
  });

  it("setting off → the web stays as it is", () => {
    expect(
      plan(item({ status: "archived" }), current(), {
        hideWhenArchivedInTonbab: false,
      }).visibility,
    ).toBe("none");
  });

  it("back to active only clears the flag (never auto-publishes)", () => {
    expect(plan(item(), current({ hiddenBySource: true })).visibility).toBe(
      "available_again",
    );
  });

  it("deleted in Tonbab: hidden and flagged, nothing else written", () => {
    const p = plan(item({ status: "deleted" }));
    expect(p.visibility).toBe("hide");
    expect(p.variantUpdates).toEqual([]);
    expect(p.vendor).toBeUndefined();
  });
});

describe("seed on creation", () => {
  it("copies TH/EN name and description once", () => {
    const s = seedFromSnapshot(item());
    expect(s.localizations.en.title).toBe("New name");
    expect(s.localizations.th.title).toBe("ชื่อใหม่");
    expect(s.warnings).toEqual([]);
  });

  it("falls back to the Thai name for English and flags it", () => {
    const s = seedFromSnapshot(item({ name: { th: "ไทยเท่านั้น" } }));
    expect(s.localizations.en.title).toBe("ไทยเท่านั้น");
    expect(s.warnings).toContain("needs_english_title");
  });
});
