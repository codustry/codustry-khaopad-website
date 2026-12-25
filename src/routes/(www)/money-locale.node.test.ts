/**
 * Cart and checkout show money in the page's language, like the product
 * page and the discount field (source assertions; no DOM in vitest).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatSatang, type Satang } from "$plugins/shop/money";

const read = (p: string) => readFileSync(join(process.cwd(), p), "utf8");

describe("cart and checkout money formatting", () => {
  it.each([
    "src/routes/(www)/[locale]/cart/+page.svelte",
    "src/routes/(www)/[locale]/checkout/+page.svelte",
  ])("%s passes the page locale to every formatSatang call", (file) => {
    const src = read(file);
    const calls = src.match(/formatSatang\(/g) ?? [];
    const localized = src.match(/ as Satang, locale\)/g) ?? [];
    expect(calls.length).toBeGreaterThan(0);
    expect(localized.length).toBe(calls.length);
  });

  it("the two locales really differ", () => {
    expect(formatSatang(11500 as Satang, "th")).not.toBe(
      formatSatang(11500 as Satang, "en"),
    );
  });
});
