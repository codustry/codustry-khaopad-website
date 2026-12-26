import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  __resetSitemapSourceForTests,
  setSitemapSource,
  type SitemapSourceContext,
} from "./sitemap-source";
import { __resetHomeLoaderForTests, setHomeLoader } from "./home-loader";
import { mergeHomeSeo } from "./home-seo";
import type { PageSeo } from "../seo";
import { errorPageTitle } from "../seo/error-title";
import { GET } from "../../routes/sitemap-[locale].xml/+server";
import { load } from "../../routes/(www)/[locale]/+page.server";

const sitemap = async (locale = "en", env: Record<string, unknown> = {}) => {
  const res = await (GET as unknown as (e: unknown) => Promise<Response>)({
    params: { locale },
    url: new URL("https://example.com/sitemap-en.xml"),
    platform: { env },
    locals: {
      content: {
        listArticles: async () => ({ items: [] }),
        listPages: async () => [],
      },
    },
  });
  return { res, xml: await res.text() };
};

const home = (settings: unknown = null) =>
  (
    load as unknown as (
      e: unknown,
    ) => Promise<{ seo: PageSeo; deployment?: unknown }>
  )({
    params: { locale: "en" },
    url: new URL("https://example.com/en"),
    locals: { content: { getSettings: async () => settings } },
    cookies: { get: () => undefined },
    platform: { env: {} },
  });

describe("sitemap source", () => {
  beforeEach(() => __resetSitemapSourceForTests());
  afterEach(() => vi.restoreAllMocks());

  it("without a source the sitemap has only engine urls", async () => {
    const { xml } = await sitemap();
    expect(xml).toContain("<loc>https://example.com/en</loc>");
    expect(xml).not.toContain("brands");
  });

  it("appends absolute urls, optional fields and hreflang alternates", async () => {
    const source = vi.fn(async (_ctx: SitemapSourceContext) => [
      {
        path: "/en/brands/acme",
        lastmod: "2026-01-01",
        changefreq: "weekly" as const,
        priority: 0.8,
        alternates: { en: "/en/brands/acme", th: "/th/brands/acme" },
      },
      { path: "/en/brands/bare" },
    ]);
    setSitemapSource(source);
    const { xml, res } = await sitemap();
    expect(source.mock.calls[0][0]).toMatchObject({
      locale: "en",
      origin: "https://example.com",
    });
    expect(xml).toContain("<loc>https://example.com/en/brands/acme</loc>");
    expect(xml).toContain("<lastmod>2026-01-01</lastmod>");
    expect(xml).toContain("<changefreq>weekly</changefreq>");
    expect(xml).toContain("<priority>0.8</priority>");
    expect(xml).toContain(
      '<xhtml:link rel="alternate" hreflang="th" href="https://example.com/th/brands/acme" />',
    );
    // entry without lastmod emits none
    const bare = xml.split("<url>").find((u) => u.includes("brands/bare"))!;
    expect(bare).not.toContain("<lastmod>");
    expect(res.headers.get("Cache-Control")).toBe(
      "public, max-age=300, s-maxage=3600",
    );
  });

  it("honours PUBLIC_SITE_URL and escapes XML", async () => {
    setSitemapSource(() => [{ path: "/en/b?x=1&y=2" }]);
    const { xml } = await sitemap("en", {
      PUBLIC_SITE_URL: "https://www.kinetic.co.th",
    });
    expect(xml).toContain("https://www.kinetic.co.th/en/b?x=1&amp;y=2");
  });

  it("a throwing source is logged and the sitemap still serves", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    setSitemapSource(async () => {
      throw new Error("cms down");
    });
    const { res, xml } = await sitemap();
    expect(res.status).toBe(200);
    expect(xml).toContain("<loc>https://example.com/en</loc>");
    expect(spy).toHaveBeenCalled();
  });

  it("drops entries without a site-relative path", async () => {
    setSitemapSource(() => [
      { path: "https://evil.example/x" },
      { path: "en/nope" },
      { path: "/en/ok" },
    ]);
    const { xml } = await sitemap();
    expect(xml).toContain("/en/ok");
    expect(xml).not.toContain("evil.example");
    expect(xml).not.toContain("en/nope");
  });
});

describe("home seo overrides", () => {
  beforeEach(() => __resetHomeLoaderForTests());
  afterEach(() => vi.restoreAllMocks());

  it("no seoOverrides leaves the engine seo untouched", async () => {
    setHomeLoader(() => ({ a: 1 }));
    const d = await home({ siteName: "Acme" });
    expect(d.seo.title).toBe("Acme");
    expect(d.seo.description).toBeUndefined();
    expect(d.deployment).toEqual({ a: 1 });
  });

  it("merges title/description/image, appends jsonLd, strips the key", async () => {
    setHomeLoader(() => ({
      a: 1,
      seoOverrides: {
        title: "Custom",
        description: "Desc",
        image: "https://cdn.example/og.png",
        jsonLd: [{ "@type": "Organization" }],
      },
    }));
    const d = await home({ siteName: "Acme" });
    expect(d.seo).toMatchObject({
      title: "Custom",
      description: "Desc",
      image: "https://cdn.example/og.png",
    });
    expect(d.seo.jsonLd).toHaveLength(2);
    expect(d.seo.jsonLd?.[1]).toEqual({ "@type": "Organization" });
    expect(d.deployment).toEqual({ a: 1 });
  });

  it("never clobbers canonical / alternates / locale / robots", async () => {
    setHomeLoader(() => ({
      seoOverrides: {
        canonical: "https://evil/",
        alternates: { en: "x" },
        locale: "th",
        robots: "noindex,nofollow",
        description: "ok",
      },
    }));
    const d = await home();
    expect(d.seo.canonical).toBe("https://example.com/en");
    expect(d.seo.alternates?.en).toBe("https://example.com/en");
    expect(d.seo.locale).toBe("en");
    expect(d.seo.robots).toBeUndefined();
    expect(d.seo.description).toBe("ok");
  });

  it("ignores empty / wrong-typed values; a failing loader changes nothing", async () => {
    const base = { title: "T", jsonLd: [{ a: 1 }] };
    expect(
      mergeHomeSeo(base, { title: "  ", description: 5, jsonLd: "x" }),
    ).toEqual(base);
    expect(mergeHomeSeo(base, null)).toBe(base);
    vi.spyOn(console, "error").mockImplementation(() => {});
    setHomeLoader(async () => {
      throw new Error("x");
    });
    const d = await home({ siteName: "Acme" });
    expect(d.deployment).toBeNull();
    expect(d.seo.title).toBe("Acme");
  });
});

describe("error page title", () => {
  it("uses siteName when set, else the fallback", () => {
    expect(errorPageTitle(404, "Kinetic", "ข้าวผัด")).toBe("404 — Kinetic");
    expect(errorPageTitle(500, " Kinetic ", "ข้าวผัด")).toBe("500 — Kinetic");
    expect(errorPageTitle(404, "", "ข้าวผัด")).toBe("404 — ข้าวผัด");
    expect(errorPageTitle(404, undefined, "ข้าวผัด")).toBe("404 — ข้าวผัด");
  });

  it("the www error page uses it with layout siteSettings", () => {
    const src = readFileSync(
      join(process.cwd(), "src/routes/(www)/+error.svelte"),
      "utf8",
    );
    expect(src).toContain("errorPageTitle(");
    expect(src).toContain("siteSettings");
    expect(src).toContain("<title>{documentTitle}</title>");
  });
});
