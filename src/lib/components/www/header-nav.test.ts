import { describe, expect, it } from "vitest";
import { headerNavItems, sectionPath } from "./header-nav";

const L = ["en", "th"];

describe("sectionPath", () => {
  it("drops the locale, query and trailing slash", () => {
    expect(sectionPath("/th/blog/?category=news", L)).toBe("/blog");
    expect(sectionPath("https://shop.example/en/products", L)).toBe(
      "/products",
    );
    expect(sectionPath("/th", L)).toBe("/");
  });
});

describe("headerNavItems", () => {
  const builtIns = [
    { id: "b-blog", href: "/th/blog", label: "Blog" },
    { id: "b-shop", href: "/th/products", label: "Shop" },
  ];

  it("skips a built-in link the menu already has", () => {
    const menu = [
      { id: "1", href: "/th/products", label: "ร้านค้า" },
      { id: "2", href: "/th/about", label: "เกี่ยวกับเรา" },
    ];
    expect(headerNavItems(menu, builtIns, L).map((i) => i.label)).toEqual([
      "ร้านค้า",
      "เกี่ยวกับเรา",
      "Blog",
    ]);
  });

  it("keeps every built-in for an empty menu", () => {
    expect(headerNavItems([], builtIns, L)).toHaveLength(2);
  });
});
