/**
 * robots.txt, /agents.md and /llms.txt through the real route handlers,
 * against real SQLite with every migration replayed and the real
 * D1ContentProvider (settings, pages, articles, shop collections).
 */
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { d1Shim, migratedDatabase } from "../testing/sqlite-d1";
import { D1ContentProvider } from "../content/providers/d1";
import { GET as robotsGET } from "../../../routes/robots.txt/+server";
import { GET as agentsGET } from "../../../routes/agents.md/+server";
import { GET as llmsGET } from "../../../routes/llms.txt/+server";
import { GET as rssGET } from "../../../routes/feed-[locale].xml/+server";
import { GET as merchantGET } from "../../../routes/feeds/google-merchant.xml/+server";
import { GET as feedGET } from "../../../routes/feeds/[feed]/+server";

let sqlite: Database.Database;
let d1: D1Database;
let provider: D1ContentProvider;

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  provider = new D1ContentProvider(d1);
  // The shop plugin is opt-in (off by default); these tests are about
  // a store, so switch it on.
  sqlite
    .prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('enabledPlugins', '["shop"]', 'n')`,
    )
    .run();
  sqlite
    .prepare(
      `INSERT INTO users (id, email, name, role, created_at, updated_at)
       VALUES ('u1', 'a@example.com', 'A', 'admin', 'n', 'n')`,
    )
    .run();
});

type Handler = (e: unknown) => Promise<Response>;
const call = async (
  handler: unknown,
  path: string,
  env: Record<string, unknown> = {},
  params: Record<string, string> = {},
) => {
  const res = await (handler as Handler)({
    url: new URL(`https://shop.example${path}`),
    params,
    platform: { env: { DB: d1, ...env } },
    locals: { content: provider },
  });
  return { res, text: await res.text() };
};

describe("robots.txt", () => {
  it("applies saved AI blocks and custom rules in production", async () => {
    await provider.updateSettings({
      "seo.robotsBlockedBots": ["GPTBot", "ClaudeBot"],
      "seo.robotsCustom": "User-agent: Bingbot\nCrawl-delay: 5",
    });
    const { text } = await call(robotsGET, "/robots.txt", {
      WORKERS_ENV: "production",
    });
    expect(text).toContain(
      "User-agent: GPTBot\nUser-agent: ClaudeBot\nDisallow: /",
    );
    expect(text).toContain("User-agent: Bingbot\nCrawl-delay: 5");
    expect(
      text.trimEnd().endsWith("Sitemap: https://shop.example/sitemap.xml"),
    ).toBe(true);
  });

  it("ignores them outside production (fail-closed)", async () => {
    await provider.updateSettings({
      "seo.robotsCustom": "User-agent: *\nAllow: /",
    });
    const { text } = await call(robotsGET, "/robots.txt");
    expect(text).toContain("Non-production environment (unset)");
    expect(text).not.toContain("Allow: /");
  });
});

describe("/agents.md and /llms.txt", () => {
  beforeEach(async () => {
    await provider.updateSettings({
      siteName: "Demo Store",
      homepageHeroSubtitle: { en: "Everyday goods, made well." },
    });
    await provider.createPage({
      authorId: "u1",
      slug: "privacy",
      template: "legal",
      status: "published",
      localizations: {
        en: { title: "Privacy policy", body: "x" },
        th: { title: "นโยบายความเป็นส่วนตัว", body: "x" },
      },
    });
    await provider.createPage({
      authorId: "u1",
      slug: "draft-page",
      status: "draft",
      localizations: { en: { title: "Draft", body: "x" } },
    });
    const now = "2026-01-01T00:00:00.000Z";
    sqlite
      .prepare(
        `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES ('p1', 'tote', 'active', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO shop_collections (id, slug, status, created_at, updated_at) VALUES ('c1', 'bags', 'active', ?, ?)`,
      )
      .run(now, now);
    sqlite
      .prepare(
        `INSERT INTO shop_collection_localizations (collection_id, locale, title) VALUES ('c1', 'en', 'Bags'), ('c1', 'th', 'กระเป๋า')`,
      )
      .run();
    sqlite
      .prepare(
        `INSERT INTO shop_collection_products (collection_id, product_id, position) VALUES ('c1', 'p1', 0)`,
      )
      .run();
  });

  it("generates a per-locale map from live content", async () => {
    const { res, text } = await call(agentsGET, "/agents.md");
    expect(res.headers.get("content-type")).toBe(
      "text/markdown; charset=utf-8",
    );
    expect(
      text.startsWith("# Demo Store\n\n> Everyday goods, made well.\n"),
    ).toBe(true);
    expect(text).toContain(
      "- [Bags](https://shop.example/en/collections/bags): 1 products",
    );
    expect(text).toContain(
      "- [กระเป๋า](https://shop.example/th/collections/bags): 1 products",
    );
    expect(text).toContain(
      "- [นโยบายความเป็นส่วนตัว](https://shop.example/th/privacy)",
    );
    expect(text).toContain("https://shop.example/en/products");
    expect(text).not.toContain("draft-page");
    // No published articles: no blog links.
    expect(text).not.toContain("/blog");
  });

  it("shop plugin off: advertises no products, collections, feed or API", async () => {
    await provider.updateSettings({ enabledPlugins: [] });
    const { text } = await call(agentsGET, "/agents.md");
    expect(text.startsWith("# Demo Store")).toBe(true);
    expect(text).toContain("https://shop.example/th/privacy");
    expect(text).not.toContain("/products");
    expect(text).not.toContain("/collections");
    expect(text).not.toContain("/feeds/");
    expect(text).not.toContain("/api/public/shop");
    // And the product feed itself is gone.
    await expect(
      call(merchantGET, "/feeds/google-merchant.xml"),
    ).rejects.toMatchObject({ status: 404 });
    await expect(
      call(feedGET, "/feeds/meta.xml", {}, { feed: "meta.xml" }),
    ).rejects.toMatchObject({ status: 404 });
  });

  it("llms.txt mirrors agents.md, and an override replaces both", async () => {
    const a = await call(agentsGET, "/agents.md");
    const l = await call(llmsGET, "/llms.txt");
    expect(l.text).toBe(a.text);
    expect(l.res.headers.get("content-type")).toBe("text/plain; charset=utf-8");

    await provider.updateSettings({
      "seo.agentsMd": "# Hand written\n\nHello.",
    });
    expect((await call(agentsGET, "/agents.md")).text).toBe(
      "# Hand written\n\nHello.\n",
    );
    expect((await call(llmsGET, "/llms.txt")).text).toBe(
      "# Hand written\n\nHello.\n",
    );
  });
});

describe("feed utm tagging", () => {
  it("tags RSS item links but keeps the guid canonical", async () => {
    await provider.createArticle({
      authorId: "u1",
      status: "published",
      localizations: { en: { title: "Hello world", excerpt: "", body: "Hi" } },
    });
    const plain = await call(rssGET, "/feed-en.xml", {}, { locale: "en" });
    expect(plain.text).toContain(
      "<link>https://shop.example/en/blog/hello-world</link>",
    );

    const tagged = await call(
      rssGET,
      "/feed-en.xml?utm_source=ChatGPT",
      {},
      { locale: "en" },
    );
    expect(tagged.text).toContain(
      "<link>https://shop.example/en/blog/hello-world?utm_source=chatgpt&amp;utm_medium=rss</link>",
    );
    expect(tagged.text).toContain(
      '<guid isPermaLink="true">https://shop.example/en/blog/hello-world</guid>',
    );
  });
});
