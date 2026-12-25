import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";
import { isValidGtin, loadFeedCatalog, type FeedCatalog } from "./catalog";
import {
  csvCell,
  renderGoogleXml,
  renderMetaCsv,
  renderMetaXml,
  renderOpenAiJsonl,
  renderTiktokCsv,
} from "./formats";
import { feedCountry, parseFeedName } from "./index";
import { markdownToPlainText } from "./text";

/**
 * Product feed v2 against real SQLite with every migration applied.
 * The D1 shim is wrapped to refuse statements binding more than 100
 * parameters, D1's ceiling, so an unchunked IN (...) fails here.
 */
const NOW = "2026-12-01T00:00:00.000Z";
const ORIGIN = "https://shop.example";

let sqlite: Database.Database;
let d1: D1Database;

function guardBinds(inner: D1Database): D1Database {
  return {
    ...inner,
    prepare(sql: string) {
      const stmt = inner.prepare(sql);
      const wrap = (s: D1PreparedStatement): D1PreparedStatement =>
        new Proxy(s, {
          get(target, prop, recv) {
            if (prop === "bind") {
              return (...p: unknown[]) => {
                if (p.length > 100) {
                  throw new Error(
                    `D1_ERROR: too many SQL variables (${p.length})`,
                  );
                }
                return wrap(target.bind(...p));
              };
            }
            return Reflect.get(target, prop, recv);
          },
        });
      return wrap(stmt);
    },
  } as D1Database;
}

function exec(sql: string, ...params: unknown[]) {
  sqlite.prepare(sql).run(...params);
}

function product(
  id: string,
  opts: {
    status?: string;
    vendor?: string | null;
    type?: string | null;
    media?: string | null;
    bundle?: boolean;
  } = {},
) {
  exec(
    `INSERT INTO shop_products (id, slug, status, vendor, product_type, featured_media_id, is_bundle, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    `${id}-slug`,
    opts.status ?? "active",
    opts.vendor === undefined ? "Acme" : opts.vendor,
    opts.type ?? null,
    opts.media ?? null,
    opts.bundle ? 1 : 0,
    NOW,
    NOW,
  );
}

function loc(
  productId: string,
  locale: string,
  title: string,
  md: string | null = null,
) {
  exec(
    `INSERT INTO shop_product_localizations (product_id, locale, title, description_markdown) VALUES (?, ?, ?, ?)`,
    productId,
    locale,
    title,
    md,
  );
}

function variant(
  id: string,
  productId: string,
  opts: {
    sku?: string | null;
    barcode?: string | null;
    price?: number;
    compareAt?: number | null;
    title?: string;
    position?: number;
    media?: string | null;
    weight?: number | null;
    taxable?: boolean;
    status?: string;
  } = {},
) {
  exec(
    `INSERT INTO shop_product_variants (id, product_id, sku, barcode, status, title_cached, price_satang, compare_at_satang, weight_grams, taxable, position, media_id)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    id,
    productId,
    opts.sku === undefined ? `SKU-${id}` : opts.sku,
    opts.barcode ?? null,
    opts.status ?? "active",
    opts.title ?? "Default",
    opts.price ?? 10000,
    opts.compareAt ?? null,
    opts.weight ?? null,
    opts.taxable === false ? 0 : 1,
    opts.position ?? 1,
    opts.media ?? null,
  );
}

function stock(
  variantId: string,
  onHand: number,
  opts: {
    tracked?: boolean;
    continueSelling?: boolean;
    reserved?: number;
  } = {},
) {
  exec(
    `INSERT INTO shop_inventory_items (id, variant_id, tracked, continue_selling_when_out_of_stock) VALUES (?, ?, ?, ?)`,
    `inv-${variantId}`,
    variantId,
    opts.tracked === false ? 0 : 1,
    opts.continueSelling ? 1 : 0,
  );
  exec(
    `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?, 'default', ?, ?)`,
    `inv-${variantId}`,
    onHand,
    opts.reserved ?? 0,
  );
}

function option(
  productId: string,
  variantId: string,
  name: string,
  value: string,
  position = 1,
) {
  const optId = `opt-${productId}-${name}`;
  exec(
    `INSERT OR IGNORE INTO shop_product_options (id, product_id, name, position) VALUES (?, ?, ?, ?)`,
    optId,
    productId,
    name,
    position,
  );
  const valId = `val-${optId}-${value}`;
  exec(
    `INSERT OR IGNORE INTO shop_product_option_values (id, option_id, value) VALUES (?, ?, ?)`,
    valId,
    optId,
    value,
  );
  exec(
    `INSERT INTO shop_product_variant_options (variant_id, option_value_id) VALUES (?, ?)`,
    variantId,
    valId,
  );
}

function flatShipping(country: string, name: string, amount: number) {
  exec(
    `INSERT INTO shop_shipping_zones (id, name, priority, country_codes, created_at, updated_at) VALUES ('z1', 'Home', 1, ?, ?, ?)`,
    JSON.stringify([country]),
    NOW,
    NOW,
  );
  exec(
    `INSERT INTO shop_shipping_methods (id, zone_id, name, rate_type) VALUES ('m1', 'z1', ?, 'flat')`,
    name,
  );
  exec(
    `INSERT INTO shop_shipping_rates (id, method_id, amount_satang) VALUES ('r1', 'm1', ?)`,
    amount,
  );
}

function load(
  overrides: Partial<Parameters<typeof loadFeedCatalog>[1]> = {},
): Promise<FeedCatalog> {
  return loadFeedCatalog(d1, {
    origin: ORIGIN,
    locale: "en",
    country: "TH",
    siteName: "Example Store",
    ...overrides,
  });
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = guardBinds(d1Shim(sqlite));
});

describe("loadFeedCatalog", () => {
  it("lists out-of-stock variants instead of dropping them", async () => {
    product("p1");
    loc("p1", "en", "Candle");
    variant("v1", "p1");
    stock("v1", 0);
    const { items } = await load();
    expect(items).toHaveLength(1);
    expect(items[0].availability).toBe("out_of_stock");
  });

  it("follows the cart's stock rules (reserved, untracked, continue-selling, no row)", async () => {
    product("p1");
    variant("a", "p1", { position: 1, title: "A" });
    variant("b", "p1", { position: 2, title: "B" });
    variant("c", "p1", { position: 3, title: "C" });
    variant("d", "p1", { position: 4, title: "D" });
    stock("a", 2, { reserved: 2 });
    stock("b", 0, { tracked: false });
    stock("c", 0, { continueSelling: true });
    const { items } = await load();
    expect(items.map((i) => [i.variantId, i.availability])).toEqual([
      ["a", "out_of_stock"],
      ["b", "in_stock"],
      ["c", "in_stock"],
      ["d", "in_stock"],
    ]);
  });

  it("emits one item per variant with item_group_id, options and a variant URL", async () => {
    product("p1");
    loc("p1", "en", "Perfume");
    variant("v1", "p1", { sku: "PF-30", title: "30 ml", position: 1 });
    variant("v2", "p1", { sku: "PF-50", title: "50 ml", position: 2 });
    variant("gone", "p1", { status: "archived", position: 3 });
    option("p1", "v1", "Size", "30 ml");
    option("p1", "v2", "Size", "50 ml");
    option("p1", "v1", "Colour", "Amber", 2);
    const { items } = await load();
    expect(items.map((i) => i.id)).toEqual(["PF-30", "PF-50"]);
    expect(items[0]).toMatchObject({
      itemGroupId: "p1",
      title: "Perfume - 30 ml",
      link: `${ORIGIN}/en/products/p1-slug?variant=PF-30`,
      size: "30 ml",
      color: "Amber",
      options: { Size: "30 ml", Colour: "Amber" },
    });
  });

  it("single-variant products get no group id and the plain product URL", async () => {
    product("p1");
    loc("p1", "en", "Soap");
    variant("v1", "p1");
    const [item] = (await load()).items;
    expect(item.itemGroupId).toBeNull();
    expect(item.title).toBe("Soap");
    expect(item.link).toBe(`${ORIGIN}/en/products/p1-slug`);
  });

  it("uses the requested locale and falls back to the default locale", async () => {
    product("p1");
    loc("p1", "en", "Candle", "**Hand** poured.");
    loc("p1", "th", "เทียนหอม", "เทียน *ทำมือ*");
    product("p2");
    loc("p2", "en", "Soap only in English");
    variant("v1", "p1");
    variant("v2", "p2");
    const { items } = await load({ locale: "th" });
    expect(items.find((i) => i.productId === "p1")).toMatchObject({
      title: "เทียนหอม",
      description: "เทียน ทำมือ",
      link: `${ORIGIN}/th/products/p1-slug`,
    });
    expect(items.find((i) => i.productId === "p2")?.title).toBe(
      "Soap only in English",
    );
  });

  it("maps compare-at to price and the charged price to sale_price", async () => {
    product("p1");
    variant("v1", "p1", { price: 8000, compareAt: 10000 });
    variant("v2", "p1", { price: 8000, compareAt: 8000, position: 2 });
    const { items } = await load();
    expect(items[0]).toMatchObject({
      priceSatang: 10000,
      salePriceSatang: 8000,
    });
    expect(items[1]).toMatchObject({
      priceSatang: 8000,
      salePriceSatang: null,
    });
  });

  it("sends a valid barcode as gtin, otherwise the SKU as mpn", async () => {
    product("p1");
    variant("v1", "p1", { sku: "A1", barcode: "4006381333931" });
    variant("v2", "p1", { sku: "A2", barcode: "4006381333932", position: 2 });
    variant("v3", "p1", { sku: null, position: 3 });
    const { items } = await load();
    expect(items[0]).toMatchObject({ gtin: "4006381333931", mpn: null });
    expect(items[1]).toMatchObject({ gtin: null, mpn: "A2" });
    expect(items[2]).toMatchObject({ gtin: null, mpn: null, id: "v3" });
  });

  it("falls back to the site name as brand", async () => {
    product("p1", { vendor: null });
    variant("v1", "p1");
    expect((await load()).items[0].brand).toBe("Example Store");
  });

  it("adds images: variant media first, other product media as additional", async () => {
    product("p1", { media: "m-main" });
    variant("v1", "p1", { media: "m-v1", title: "A" });
    variant("v2", "p1", { position: 2, title: "B" });
    const { items } = await load();
    expect(items[0].imageLink).toBe(`${ORIGIN}/api/media/m-v1`);
    expect(items[0].additionalImageLinks).toEqual([
      `${ORIGIN}/api/media/m-main`,
    ]);
    expect(items[1].imageLink).toBe(`${ORIGIN}/api/media/m-main`);
    expect(items[1].additionalImageLinks).toEqual([`${ORIGIN}/api/media/m-v1`]);
  });

  it("quotes the cheapest shipping method for the target country", async () => {
    product("p1");
    variant("v1", "p1", { weight: 250 });
    flatShipping("TH", "Standard", 5000);
    expect((await load()).items[0].shipping).toEqual({
      country: "TH",
      service: "Standard",
      priceSatang: 5000,
    });
    expect((await load({ country: "US" })).items[0].shipping).toBeNull();
  });

  it("adds tax to taxable prices when the store charges tax on top", async () => {
    exec(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('shop.tax', ?, ?)`,
      JSON.stringify({
        enabled: true,
        defaultRatePct: 7,
        pricesIncludeTax: false,
      }),
      NOW,
    );
    product("p1");
    variant("v1", "p1", { price: 10000, compareAt: 20000 });
    variant("v2", "p1", { price: 10000, taxable: false, position: 2 });
    const { items } = await load();
    expect(items[0]).toMatchObject({
      priceSatang: 21400,
      salePriceSatang: 10700,
    });
    expect(items[1]).toMatchObject({ priceSatang: 10000 });
  });

  it("limits bundles by their components and refuses bundles with none", async () => {
    product("parts");
    variant("part", "parts");
    stock("part", 1);
    product("box", { bundle: true });
    variant("box-v", "box");
    exec(
      `INSERT INTO shop_bundle_components (bundle_variant_id, component_variant_id, quantity) VALUES ('box-v', 'part', 2)`,
    );
    product("empty", { bundle: true });
    variant("empty-v", "empty");
    const { items } = await load();
    const by = Object.fromEntries(
      items.map((i) => [i.variantId, i.availability]),
    );
    expect(by).toEqual({
      part: "in_stock",
      "box-v": "out_of_stock",
      "empty-v": "out_of_stock",
    });
  });

  it("skips drafts and stays under D1's bind limit with many products", async () => {
    product("draft", { status: "draft" });
    variant("dv", "draft");
    for (let i = 0; i < 150; i++) {
      product(`p${i}`);
      variant(`v${i}`, `p${i}`);
      stock(`v${i}`, 1);
    }
    const { items } = await load();
    expect(items).toHaveLength(150);
    expect(items.some((i) => i.productId === "draft")).toBe(false);
  });
});

describe("feed formats", () => {
  async function sample(): Promise<FeedCatalog> {
    product("p1", { media: "m1", type: "Home > Candles" });
    loc("p1", "en", 'Candle "Amber", large', "Line one\n\nLine two");
    variant("v1", "p1", {
      sku: "C-1",
      title: "Small",
      price: 8000,
      compareAt: 10000,
      barcode: "4006381333931",
      weight: 300,
    });
    variant("v2", "p1", { sku: "C-2", title: "Large", position: 2 });
    stock("v2", 0);
    option("p1", "v1", "Size", "Small");
    option("p1", "v2", "Size", "Large");
    flatShipping("TH", "Standard", 5000);
    return load();
  }

  it("Google XML: listed OOS, group, sale price, gtin, shipping, site title", async () => {
    const xml = renderGoogleXml(await sample());
    expect(xml).toContain("<title>Example Store</title>");
    expect(xml).not.toContain("Khao Pad shop");
    expect(xml).toContain("<g:id>C-1</g:id>");
    expect(xml).toContain("<g:item_group_id>p1</g:item_group_id>");
    expect(xml).toContain("<g:price>100.00 THB</g:price>");
    expect(xml).toContain("<g:sale_price>80.00 THB</g:sale_price>");
    expect(xml).toContain("<g:gtin>4006381333931</g:gtin>");
    expect(xml).toContain("<g:mpn>C-2</g:mpn>");
    expect(xml).toContain("<g:availability>out_of_stock</g:availability>");
    expect(xml).toContain("<g:size>Small</g:size>");
    expect(xml).toContain("<g:shipping_weight>300 g</g:shipping_weight>");
    expect(xml).toMatch(
      /<g:shipping>\s*<g:country>TH<\/g:country>\s*<g:service>Standard<\/g:service>\s*<g:price>50.00 THB<\/g:price>/,
    );
    expect(xml).toContain("<g:description>Line one Line two</g:description>");
    expect(xml).toContain("&quot;Amber&quot;");
    expect(xml.match(/<item>/g)).toHaveLength(2);
  });

  it("Meta XML uses spaced availability values", async () => {
    const xml = renderMetaXml(await sample());
    expect(xml).toContain("<g:availability>out of stock</g:availability>");
    expect(xml).toContain("<g:availability>in stock</g:availability>");
  });

  it("Meta CSV: header, quoting and shipping tuple", async () => {
    const csv = renderMetaCsv(await sample());
    const [header, first] = csv.split("\r\n");
    expect(header.split(",").slice(0, 7)).toEqual([
      "id",
      "item_group_id",
      "title",
      "description",
      "availability",
      "condition",
      "price",
    ]);
    expect(first).toContain('"Candle ""Amber"", large - Small"');
    expect(first).toContain("in stock");
    expect(first).toContain("100.00 THB,80.00 THB");
    expect(first).toContain("TH::Standard:50.00 THB");
    expect(csv.endsWith("\r\n")).toBe(true);
  });

  it("TikTok CSV keys rows by sku_id", async () => {
    const csv = renderTiktokCsv(await sample());
    expect(csv.split("\r\n")[0].startsWith("sku_id,item_group_id,title")).toBe(
      true,
    );
    expect(csv).toContain("\r\nC-2,p1,");
    expect(csv).toContain("out of stock");
  });

  it("OpenAI JSONL: required fields, variants and discovery-only flags", async () => {
    const lines = renderOpenAiJsonl(await sample())
      .trim()
      .split("\n")
      .map((l) => JSON.parse(l));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatchObject({
      item_id: "C-1",
      title: 'Candle "Amber", large - Small',
      url: `${ORIGIN}/en/products/p1-slug?variant=C-1`,
      brand: "Acme",
      seller_name: "Example Store",
      image_url: `${ORIGIN}/api/media/m1`,
      availability: "in_stock",
      price: "100.00 THB",
      sale_price: "80.00 THB",
      target_countries: ["TH"],
      group_id: "p1",
      listing_has_variations: true,
      variant_dict: { Size: "Small" },
      gtin: "4006381333931",
      product_category: "Home > Candles",
      weight: "300",
      item_weight_unit: "g",
      shipping: "TH::Standard:50.00 THB",
      is_eligible_search: true,
      is_eligible_checkout: false,
    });
    expect(lines[1].availability).toBe("out_of_stock");
    expect(lines[0].group_id).not.toBe(lines[0].item_id);
  });

  it("empty catalogs render valid empty documents", async () => {
    const empty = await load();
    expect(renderGoogleXml(empty)).toContain("<channel>");
    expect(renderMetaCsv(empty).split("\r\n")[0].startsWith("id,")).toBe(true);
    expect(renderOpenAiJsonl(empty)).toBe("");
  });
});

describe("feed helpers", () => {
  it("parses feed names", () => {
    expect(parseFeedName("google-merchant-th.xml")).toEqual({
      channel: "google-merchant",
      format: "xml",
      locale: "th",
    });
    expect(parseFeedName("meta.csv")).toEqual({
      channel: "meta",
      format: "csv",
      locale: null,
    });
    expect(parseFeedName("meta-en.xml")).toEqual({
      channel: "meta",
      format: "xml",
      locale: "en",
    });
    expect(parseFeedName("openai.jsonl")?.channel).toBe("openai");
    expect(parseFeedName("tiktok.xml")).toBeNull();
    expect(parseFeedName("google-merchant-fr.xml")).toBeNull();
    expect(parseFeedName("../etc.xml")).toBeNull();
  });

  it("reads the target country", () => {
    expect(feedCountry(new URL("https://x/f?country=us"))).toBe("US");
    expect(feedCountry(new URL("https://x/f?country=USA"))).toBe("TH");
    expect(feedCountry(new URL("https://x/f"))).toBe("TH");
  });

  it("validates GTIN check digits", () => {
    expect(isValidGtin("4006381333931")).toBe(true);
    expect(isValidGtin("96385074")).toBe(true);
    expect(isValidGtin("036000291452")).toBe(true);
    expect(isValidGtin("4006381333932")).toBe(false);
    expect(isValidGtin("12345")).toBe(false);
    expect(isValidGtin(null)).toBe(false);
  });

  it("strips Markdown to plain text", () => {
    expect(
      markdownToPlainText(
        "# Title\n\n- **bold** [link](https://x) ![img](a.png)\n> quote <b>x</b>",
      ),
    ).toBe("Title bold link quote x");
  });

  it("quotes CSV cells only when needed", () => {
    expect(csvCell("a")).toBe("a");
    expect(csvCell('a,"b"')).toBe('"a,""b"""');
    expect(csvCell(null)).toBe("");
  });
});
