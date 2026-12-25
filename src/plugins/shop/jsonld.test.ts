import { describe, expect, it } from "vitest";
import { buildCollectionJsonLd, buildProductJsonLd } from "./jsonld";

const parse = (s: string) => JSON.parse(s.replace(/\\u003c/g, "<"));

describe("product JSON-LD URLs", () => {
  const canonicalUrl = "https://shop.example/th/products/pad-thai-kit";

  it("uses the page canonical for Product.url and Offer.url", () => {
    const json = parse(
      buildProductJsonLd({
        canonicalUrl,
        title: "Pad Thai Kit",
        variants: [{ sku: "PT-1", priceSatang: 10000, available: 3 }],
      }),
    );
    expect(json.url).toBe(canonicalUrl);
    expect(json.offers.url).toBe(canonicalUrl);
  });

  it("uses the page canonical for AggregateOffer.url", () => {
    const json = parse(
      buildProductJsonLd({
        canonicalUrl,
        title: "Pad Thai Kit",
        variants: [
          { sku: "PT-1", priceSatang: 10000, available: 3 },
          { sku: "PT-2", priceSatang: 15000, available: 0 },
        ],
      }),
    );
    expect(json.offers["@type"]).toBe("AggregateOffer");
    expect(json.offers.url).toBe(canonicalUrl);
  });

  it("never emits an unprefixed /products/ URL", () => {
    const out = buildProductJsonLd({
      canonicalUrl,
      title: "Pad Thai Kit",
      variants: [{ sku: "PT-1", priceSatang: 10000, available: 3 }],
    });
    expect(out).not.toMatch(/example\/products\//);
  });
});

describe("collection JSON-LD URLs", () => {
  it("uses the page canonical and locale-prefixed product URLs", () => {
    const json = parse(
      buildCollectionJsonLd({
        canonicalUrl: "https://shop.example/th/collections/kits",
        productUrl: (slug) => `https://shop.example/th/products/${slug}`,
        title: "Kits",
        productSlugs: ["a", "b"],
      }),
    );
    expect(json.url).toBe("https://shop.example/th/collections/kits");
    expect(
      json.mainEntity.itemListElement.map((i: { url: string }) => i.url),
    ).toEqual([
      "https://shop.example/th/products/a",
      "https://shop.example/th/products/b",
    ]);
  });
});
