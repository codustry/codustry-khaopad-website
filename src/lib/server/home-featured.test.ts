import { describe, expect, it } from "vitest";
import { HOME_LIMITS, pickHomeFeatured } from "./home-featured";
import type { BrowseProduct } from "$lib/components/shop/browse";

const product = (i: number): BrowseProduct => ({
  id: `p${i}`,
  slug: `p${i}`,
  vendor: null,
  productType: null,
  featuredMediaId: null,
  createdAt: `2026-01-${String(i + 1).padStart(2, "0")}T00:00:00.000Z`,
  publishedAt: null,
  titles: { en: `Product ${i}` },
  priceMinSatang: 100,
  priceMaxSatang: 100,
  inStock: true,
  optionValues: {},
  collectionSlugs: [],
});

describe("pickHomeFeatured", () => {
  it("shows the newest products, capped", () => {
    const products = Array.from({ length: 12 }, (_, i) => product(i));
    const out = pickHomeFeatured({ products, collections: [] }, [], "th");
    expect(out.products).toHaveLength(HOME_LIMITS.products);
    expect(out.products[0].id).toBe("p11");
  });

  it("localizes collections and skips empty ones", () => {
    const out = pickHomeFeatured(
      {
        products: [],
        collections: [
          {
            id: "c1",
            slug: "kitchen",
            featuredMediaId: null,
            titles: { en: "Kitchen", th: "ครัว" },
            productCount: 3,
          },
          {
            id: "c2",
            slug: "empty",
            featuredMediaId: null,
            titles: { en: "Empty" },
            productCount: 0,
          },
        ],
      },
      [],
      "th",
    );
    expect(out.collections.map((c) => c.title)).toEqual(["ครัว"]);
  });

  it("uses the article's locale and falls back to English", () => {
    const out = pickHomeFeatured(
      null,
      [
        {
          slug: "a",
          coverMediaId: null,
          publishedAt: null,
          localizations: {
            en: { title: "Hello", excerpt: "" },
            th: { title: "สวัสดี", excerpt: "" },
          },
        },
        {
          slug: "b",
          coverMediaId: null,
          publishedAt: null,
          localizations: { en: { title: "Only EN", excerpt: "" } },
        },
      ],
      "th",
    );
    expect(out.articles.map((a) => a.title)).toEqual(["สวัสดี", "Only EN"]);
    expect(out.products).toEqual([]);
  });
});
