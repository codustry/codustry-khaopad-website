/**
 * Storefront search with the optional shop plugin off: articles only,
 * and the products index is never queried (v5.1).
 */
import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const searchProducts = vi.fn(async () => [
  { productId: "p1", slug: "tee", title: "Tee", priceFromSatang: 1000 },
]);
vi.mock("$plugins/shop/search", () => ({
  searchProducts,
  MIN_QUERY_LENGTH: 2,
}));
vi.mock("$lib/server/search/synonyms", () => ({
  storefrontQueryExpansions: async () => [],
}));

const { load } = await import("./+page.server");

function event(enabledPlugins: string[]) {
  const getSettings = vi.fn(async () => ({ enabledPlugins }));
  return {
    getSettings,
    ev: {
      params: { locale: "en" },
      url: new URL("https://site.example/en/search?q=tee"),
      platform: { env: { DB: {} } },
      locals: {
        content: {
          getSettings,
          searchArticles: async () => [{ articleId: "a1" }],
          getArticle: async () => ({
            id: "a1",
            slug: "hello",
            localizations: { en: { title: "Hello" } },
          }),
        },
      },
    },
  };
}

describe("/[locale]/search and the shop plugin", () => {
  it("off: no products section, products index not queried, one settings read", async () => {
    searchProducts.mockClear();
    const { ev, getSettings } = event([]);
    const data = (await (load as (e: unknown) => unknown)(ev)) as {
      hasShop: boolean;
      products: unknown[];
      articles: Array<{ slug: string }>;
    };
    expect(data.hasShop).toBe(false);
    expect(data.products).toEqual([]);
    expect(data.articles.map((a) => a.slug)).toEqual(["hello"]);
    expect(searchProducts).not.toHaveBeenCalled();
    expect(getSettings).toHaveBeenCalledTimes(1);
  });

  it("on: products come back", async () => {
    const { ev } = event(["shop"]);
    const data = (await (load as (e: unknown) => unknown)(ev)) as {
      hasShop: boolean;
      products: Array<{ slug: string }>;
    };
    expect(data.hasShop).toBe(true);
    expect(data.products.map((p) => p.slug)).toEqual(["tee"]);
  });

  it("the page hides the products heading when the shop is off", () => {
    const page = readFileSync(
      join(import.meta.dirname, "+page.svelte"),
      "utf8",
    );
    const gate = page.indexOf("{#if data.hasShop}");
    expect(gate).toBeGreaterThan(-1);
    expect(page.indexOf("m.shop_search_products_heading()")).toBeGreaterThan(
      gate,
    );
  });
});
