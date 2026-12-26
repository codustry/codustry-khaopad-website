import { describe, expect, it } from "vitest";
import { localizeNavUrl, navItemHref } from "./navigation";
import type { NavigationItemRecord } from "./types";
import { resolveNav } from "$lib/components/www/chrome";

/**
 * #200: one custom navigation row serves every locale, so a bare site
 * path is locale-prefixed at render. Everything that is not a bare
 * localized-page path passes through unchanged.
 */
const lookup = {
  pageSlugById: new Map<string, string>(),
  articleSlugById: new Map<string, string>(),
  categorySlugById: new Map<string, string>(),
  tagSlugById: new Map<string, string>(),
};

const custom = (customUrl: string | null): NavigationItemRecord =>
  ({
    id: "n1",
    menuId: "m1",
    parentId: null,
    position: 0,
    kind: "custom",
    targetId: null,
    customUrl,
    labels: { en: "Link" },
  }) as unknown as NavigationItemRecord;

describe("custom navigation URL locale prefix", () => {
  it.each([
    // bare site paths get the render locale
    ["/products", "en", "/en/products"],
    ["/products", "th", "/th/products"],
    ["/about/team", "th", "/th/about/team"],
    ["/", "th", "/th"],
    ["/products/", "en", "/en/products/"],
    ["/products?sort=new", "th", "/th/products?sort=new"],
    ["/about#team", "th", "/th/about#team"],
    ["/?ref=nav", "en", "/en?ref=nav"],
    ["/cart", "th", "/th/cart"],
    // a segment that merely starts like a locale is still a bare path
    ["/english", "th", "/th/english"],
    ["/en-us", "th", "/th/en-us"],
    // already prefixed: unchanged, even when it is not the render locale
    ["/en/about", "th", "/en/about"],
    ["/th", "en", "/th"],
    ["/th?x=1", "en", "/th?x=1"],
    // engine paths outside /[locale]/
    ["/api/health", "th", "/api/health"],
    ["/admin", "th", "/admin"],
    ["/feeds/google-merchant.xml", "th", "/feeds/google-merchant.xml"],
    // file-like paths
    ["/sitemap.xml", "th", "/sitemap.xml"],
    ["/robots.txt", "th", "/robots.txt"],
    ["/files/brochure.pdf", "th", "/files/brochure.pdf"],
    // absolute URLs, fragments and queries
    ["https://example.com/products", "th", "https://example.com/products"],
    ["mailto:hi@example.com", "th", "mailto:hi@example.com"],
    ["tel:+6620000000", "th", "tel:+6620000000"],
    ["#contact", "th", "#contact"],
    ["?q=x", "th", "?q=x"],
  ] as const)("%s (%s) -> %s", (url, locale, expected) => {
    expect(localizeNavUrl(url, locale)).toBe(expected);
    expect(navItemHref(custom(url), locale, lookup)).toBe(expected);
  });

  it("honours the supported-locale list it is given", () => {
    expect(localizeNavUrl("/de/produkte", "en", ["en", "th", "de"])).toBe(
      "/de/produkte",
    );
    expect(localizeNavUrl("/de/produkte", "en", ["en", "th"])).toBe(
      "/en/de/produkte",
    );
  });

  it("still neutralises unsafe or empty URLs before prefixing", () => {
    for (const bad of ["javascript:alert(1)", "//evil.example", "", null]) {
      expect(navItemHref(custom(bad), "th", lookup)).toBe("#");
    }
  });
});

describe("resolveNav", () => {
  const fallback = [{ id: "f", href: "/en/products", label: "Products" }];

  it("uses the CMS menu when it has items", () => {
    const cms = [{ id: "c", href: "/en/blog", label: "Blog" }];
    expect(resolveNav(cms, fallback)).toBe(cms);
  });

  it("falls back when the CMS menu is empty or missing", () => {
    expect(resolveNav([], fallback)).toBe(fallback);
    expect(resolveNav(undefined, fallback)).toBe(fallback);
    expect(resolveNav(null, fallback)).toBe(fallback);
  });
});
