/**
 * Source pins for the product / collection search listing: the loaders
 * must keep using the shared helpers rather than drifting back to a
 * raw Markdown slice or a missing og:image.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (rel: string) =>
  readFileSync(new URL(rel, import.meta.url).pathname, "utf8");

describe("product page head", () => {
  const src = read("./[locale]/products/[slug]/+page.server.ts");

  it("builds the description from plain text, not a Markdown slice", () => {
    expect(src).toContain("metaDescriptionFromMarkdown(");
    expect(src).not.toMatch(/descriptionMarkdown\.slice\(/);
  });

  it("prefers the per-locale override; the legacy one is English-only", () => {
    expect(src).toMatch(
      /localization\.seoTitle\?\.trim\(\) \|\|\s*legacy\?\.seoTitle\?\.trim\(\) \|\|\s*localization\.title/,
    );
    expect(src).toContain(
      'const legacy = seoLocale === "en" ? product : null;',
    );
  });

  it("sets og:image, hreflang alternates, breadcrumbs, noindex and the title template", () => {
    expect(src).toMatch(/image: ogMediaId/);
    expect(src).toMatch(/alternates,/);
    expect(src).toContain("breadcrumbJsonLd(");
    expect(src).toContain('robots: product.noindex ? "noindex,follow"');
    expect(src).toContain("applyTitleTemplate(");
  });
});

describe("collection page head", () => {
  const src = read("./[locale]/collections/[slug]/+page.server.ts");
  it("uses the same helpers", () => {
    expect(src).toContain("metaDescriptionFromMarkdown(");
    expect(src).toContain("breadcrumbJsonLd(");
    expect(src).toContain("applyTitleTemplate(");
    expect(src).not.toMatch(/descriptionMarkdown\.slice\(/);
  });
});
