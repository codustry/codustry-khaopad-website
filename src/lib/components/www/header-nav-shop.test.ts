/**
 * The default header's built-in links and the optional shop plugin
 * (v5.1): no Shop link while it is off; the CMS menu is never filtered.
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { builtInHeaderLinks, headerNavItems } from "./header-nav";

const labels = { blog: "Blog", shop: "Shop", careers: "Careers" };
const href = (p: string) => `/en${p}`;
const LOCALES = ["en", "th"];

describe("builtInHeaderLinks", () => {
  it("shop off: Blog only, no /products", () => {
    const links = builtInHeaderLinks({
      href,
      labels,
      hasShop: false,
      hasCareers: false,
    });
    expect(links.map((l) => l.href)).toEqual(["/en/blog"]);
  });

  it("shop on: Blog and Shop; Careers only with a feed", () => {
    expect(
      builtInHeaderLinks({
        href,
        labels,
        hasShop: true,
        hasCareers: false,
      }).map((l) => l.href),
    ).toEqual(["/en/blog", "/en/products"]);
    expect(
      builtInHeaderLinks({ href, labels, hasShop: true, hasCareers: true }).map(
        (l) => l.href,
      ),
    ).toEqual(["/en/blog", "/en/products", "/en/careers"]);
  });

  it("never drops an operator's own menu link, even one at /products", () => {
    // A company site's own catalogue page lives at /products with the
    // shop plugin off; its menu entry must stay.
    const menu = [{ id: "m1", href: "/en/products", label: "Our machines" }];
    const items = headerNavItems(
      menu,
      builtInHeaderLinks({ href, labels, hasShop: false, hasCareers: false }),
      LOCALES,
    );
    expect(items.map((i) => i.label)).toEqual(["Our machines", "Blog"]);
  });
});

describe("SiteHeader with the shop off", () => {
  const src = readFileSync(
    join(process.cwd(), "src/lib/components/www/SiteHeader.svelte"),
    "utf8",
  );

  it("wraps the account and cart icons in {#if hasShop}", () => {
    const open = src.indexOf("{#if hasShop}");
    expect(open).toBeGreaterThan(-1);
    // Everything from the gate to the language switcher is shop chrome.
    const block = src.slice(open, src.indexOf("href={alternateHref}", open));
    expect(block).toContain('localePath(loc, "/account")');
    expect(block).toContain('localePath(loc, "/cart")');
    expect(block).toContain("<ShoppingCart");
    expect(block.trimEnd().split("\n").slice(-2).join("\n")).toMatch(
      /\{\/if\}\s*<a$/,
    );
    // And nowhere else in the header.
    expect(src.lastIndexOf('"/cart"')).toBeLessThan(open + block.length);
  });

  it("asks header search for no product suggestions", () => {
    expect(src.match(/suggest=\{hasShop\}/g)?.length).toBe(2);
  });

  it("gets hasShop from the storefront layout", () => {
    const layout = readFileSync(
      join(process.cwd(), "src/routes/(www)/+layout.svelte"),
      "utf8",
    );
    expect(layout).toMatch(/hasShop: data\.hasShop !== false/);
  });
});

describe("DefaultHome with the shop off", () => {
  it("offers the Shop hero button only while the shop is on", () => {
    const home = readFileSync(
      join(process.cwd(), "src/lib/components/www/DefaultHome.svelte"),
      "utf8",
    );
    expect(home).toMatch(
      /const hasShop = \$derived\(page\.data\.hasShop !== false\)/,
    );
    const gate = home.indexOf("{#if hasShop}");
    const cta = home.indexOf("m.home_cta_shop()");
    expect(gate).toBeGreaterThan(-1);
    expect(cta).toBeGreaterThan(gate);
    expect(home.indexOf("{/if}", gate)).toBeGreaterThan(cta);
  });
});
