/**
 * Thai on the public site (source assertions; vitest runs in node with no
 * DOM, so these pin the markup and CSS that the browser checks verified).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as m from "$lib/paraglide/messages";

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), "utf8");

describe("Thai typography on the storefront", () => {
  const css = read("src/app.css");

  it("removes tracking and uppercase for Thai pages, not only in the admin", () => {
    expect(css).toMatch(
      /:root:lang\(th\) :where\(body, body \*\)\s*\{\s*letter-spacing: normal;/,
    );
    expect(css).toMatch(
      /:root:lang\(th\) \.uppercase\s*\{\s*text-transform: none;/,
    );
    expect(css).toMatch(
      /:root:lang\(th\) :where\(h1, h2, h3\)\s*\{\s*line-height: 1\.4;/,
    );
  });
});

describe("product list SEO is localized", () => {
  it("has Thai and English title and description", () => {
    expect(m.shop_seo_products_title({ site: "ร้าน" }, { locale: "th" })).toBe(
      "ร้าน — ร้านค้า",
    );
    expect(m.shop_seo_products_title({ site: "Shop" }, { locale: "en" })).toBe(
      "Shop — Shop",
    );
    expect(
      m.shop_seo_products_description({ site: "X" }, { locale: "th" }),
    ).toContain("X");
    const src = read("src/routes/(www)/[locale]/products/+page.server.ts");
    expect(src).toContain("m.shop_seo_products_title(");
    expect(src).not.toContain("— Shop`");
  });
});

describe("product page", () => {
  const pdp = read("src/routes/(www)/[locale]/products/[slug]/+page.svelte");

  it("resets per-product state when navigating between products", () => {
    expect(pdp).toMatch(
      /\$effect\(\(\) => \{\s*const next = product\.selectedVariantId;\s*void product\.id;/,
    );
    for (const v of [
      "selectedId = next",
      "added = false",
      "addError = null",
      "bisDone = false",
    ]) {
      expect(pdp).toContain(v);
    }
  });

  it("announces the add-to-cart result and labels sold-out variants", () => {
    expect(pdp).toMatch(
      /role="status" aria-live="polite"[^>]*>\s*\{addError \?\? \(added \? m\.shop_added_to_cart_sr\(\)/,
    );
    expect(pdp).toContain("m.shop_variant_sold_out_sr()");
  });
});

describe("cart", () => {
  const cart = read("src/routes/(www)/[locale]/cart/+page.svelte");

  it("uses 44px quantity buttons on phones", () => {
    expect(cart).toContain("h-11 w-11");
    expect(cart).toContain("sm:h-8 sm:w-8");
  });
});
