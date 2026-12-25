/**
 * Checkout form input hints (source assertions; vitest has no DOM here).
 * Browsers and password managers fill addresses from these tokens, and
 * phones show the right keyboard from inputmode/type.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const src = readFileSync(
  join(process.cwd(), "src/routes/(www)/[locale]/checkout/+page.svelte"),
  "utf8",
);

describe("checkout inputs", () => {
  it.each([
    ['id="email"', 'autocomplete="email"'],
    ['id="ship-name"', 'autocomplete="shipping name"'],
    ['id="ship-line1"', 'autocomplete="shipping address-line1"'],
    ['id="ship-line2"', 'autocomplete="shipping address-line2"'],
    ['id="ship-city"', 'autocomplete="shipping address-level2"'],
    ['id="ship-region"', 'autocomplete="shipping address-level1"'],
    ['id="ship-postal"', 'autocomplete="shipping postal-code"'],
    ['id="ship-country"', 'autocomplete="shipping country"'],
    ['id="ship-phone"', 'autocomplete="shipping tel"'],
  ])("%s carries %s", (id, token) => {
    const start = src.indexOf(id);
    expect(start).toBeGreaterThan(-1);
    const tagEnd = src.indexOf(">", start);
    expect(src.slice(start, tagEnd)).toContain(token);
  });

  it("phone uses a tel keyboard and Thai postcodes a numeric one", () => {
    expect(src).toMatch(/id="ship-phone"\s+type="tel"\s+inputmode="tel"/);
    expect(src).toContain(
      "inputmode={addr.countryCode === 'TH' ? 'numeric' : 'text'}",
    );
  });

  it("country is a select defaulting to Thailand that refreshes quotes on change", () => {
    expect(src).toMatch(
      /<select\s+id="ship-country"[^>]*onchange=\{refreshQuotes\}/,
    );
    expect(src).toContain("|| DEFAULT_COUNTRY");
    expect(src).not.toMatch(/id="ship-country"[^>]*onblur/);
  });
});
