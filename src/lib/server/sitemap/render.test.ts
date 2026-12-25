import { describe, expect, it } from "vitest";
import {
  maxIso,
  parseSitemapParam,
  renderSitemapIndex,
  renderUrlset,
  sitemapFileName,
} from "./render";
import { buildIndexNowPayload, isValidIndexNowKey } from "../seo/indexnow";

describe("parseSitemapParam", () => {
  const L = ["en", "th"];
  it("reads a locale and an optional page", () => {
    expect(parseSitemapParam("en", L)).toEqual({ locale: "en", page: 1 });
    expect(parseSitemapParam("th-3", L)).toEqual({ locale: "th", page: 3 });
  });
  it.each(["fr", "en-1", "en-0", "en-x", "en-01", "-2", "en-999999"])(
    "rejects %j",
    (p) => {
      expect(parseSitemapParam(p, L)).toBeNull();
    },
  );
  it("names files the same way", () => {
    expect(sitemapFileName("en", 1)).toBe("sitemap-en.xml");
    expect(sitemapFileName("en", 2)).toBe("sitemap-en-2.xml");
  });
});

describe("renderUrlset", () => {
  it("renders alternates, images and optional fields, escaped", () => {
    const xml = renderUrlset("https://site.example", [
      {
        path: "/en/blog?tag=a&b",
        lastmod: "2026-01-02T00:00:00.000Z",
        alternates: [{ locale: "th", path: "/th/x" }],
        images: ["/api/media/m1", "https://cdn.example/i.jpg"],
      },
      { path: "/en/bare", lastmod: null },
    ]);
    expect(xml).toContain(
      'xmlns:image="http://www.google.com/schemas/sitemap-image/1.1"',
    );
    expect(xml).toContain(
      "<loc>https://site.example/en/blog?tag=a&amp;b</loc>",
    );
    expect(xml).toContain(
      '<xhtml:link rel="alternate" hreflang="th" href="https://site.example/th/x" />',
    );
    expect(xml).toContain(
      "<image:image><image:loc>https://site.example/api/media/m1</image:loc></image:image>",
    );
    expect(xml).toContain("<image:loc>https://cdn.example/i.jpg</image:loc>");
    const bare = xml.split("<url>").find((u) => u.includes("/en/bare"))!;
    expect(bare).not.toContain("<lastmod>");
  });

  it("renders a sitemap index", () => {
    expect(
      renderSitemapIndex([{ loc: "https://s.example/sitemap-en.xml" }]),
    ).toContain(
      "<sitemap><loc>https://s.example/sitemap-en.xml</loc></sitemap>",
    );
  });

  it("maxIso ignores empties", () => {
    expect(maxIso([null, "2026-01-01", undefined, "2026-02-01"])).toBe(
      "2026-02-01",
    );
    expect(maxIso([null])).toBeNull();
  });
});

describe("IndexNow helpers", () => {
  it("validates keys", () => {
    expect(isValidIndexNowKey("0123456789abcdef")).toBe(true);
    expect(isValidIndexNowKey("short")).toBe(false);
    expect(isValidIndexNowKey("has space 123456")).toBe(false);
    expect(isValidIndexNowKey(undefined)).toBe(false);
  });
  it("builds a deduplicated payload with the key location", () => {
    expect(
      buildIndexNowPayload("https://shop.example", "0123456789abcdef", [
        "/en/a",
        "/en/a",
        "/th/a",
      ]),
    ).toEqual({
      host: "shop.example",
      key: "0123456789abcdef",
      keyLocation: "https://shop.example/indexnow-key.txt",
      urlList: ["https://shop.example/en/a", "https://shop.example/th/a"],
    });
  });
});
