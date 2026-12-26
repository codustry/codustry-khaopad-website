/**
 * Sitemap v2 and the IndexNow sweep against real SQLite with every
 * migration replayed, through the real route handlers and the real
 * D1ContentProvider.
 */
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { d1Shim, migratedDatabase } from "../testing/sqlite-d1";
import { D1ContentProvider } from "../content/providers/d1";
import { GET as childGET } from "../../../routes/sitemap-[locale].xml/+server";
import { GET as indexGET } from "../../../routes/sitemap.xml/+server";
import { runIndexNowSweep } from "../seo/indexnow";
import { PAGE_SIZE } from "./build";

let sqlite: Database.Database;
let d1: D1Database;

const T_OLD = "2026-01-01T00:00:00.000Z";
const T_NEW = "2026-03-01T00:00:00.000Z";
const FUTURE = "2999-01-01T00:00:00.000Z";

function run(sql: string, ...params: unknown[]) {
  sqlite.prepare(sql).run(...params);
}

function article(
  id: string,
  opts: {
    locales?: string[];
    updatedAt?: string;
    publishedAt?: string | null;
    status?: string;
    categoryId?: string | null;
    cover?: string | null;
    tagId?: string;
  } = {},
) {
  run(
    `INSERT INTO articles (id, slug, author_id, status, published_at, category_id, cover_media_id, created_at, updated_at)
     VALUES (?, ?, 'u1', ?, ?, ?, ?, ?, ?)`,
    id,
    id,
    opts.status ?? "published",
    opts.publishedAt ?? null,
    opts.categoryId ?? null,
    opts.cover ?? null,
    T_OLD,
    opts.updatedAt ?? T_OLD,
  );
  for (const l of opts.locales ?? ["en"]) {
    run(
      `INSERT INTO article_localizations (id, article_id, locale, title, body) VALUES (?, ?, ?, ?, 'b')`,
      `${id}-${l}`,
      id,
      l,
      id,
    );
  }
  if (opts.tagId)
    run(
      `INSERT INTO article_tags (article_id, tag_id) VALUES (?, ?)`,
      id,
      opts.tagId,
    );
}

function product(
  id: string,
  locales: string[],
  opts: { status?: string; updatedAt?: string; media?: string } = {},
) {
  run(
    `INSERT INTO shop_products (id, slug, status, featured_media_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)`,
    id,
    id,
    opts.status ?? "active",
    opts.media ?? null,
    T_OLD,
    opts.updatedAt ?? T_OLD,
  );
  for (const l of locales) {
    run(
      `INSERT INTO shop_product_localizations (product_id, locale, title) VALUES (?, ?, ?)`,
      id,
      l,
      id,
    );
  }
}

beforeEach(() => {
  sqlite = migratedDatabase();
  d1 = d1Shim(sqlite);
  run(
    `INSERT INTO users (id, email, name, role, created_at, updated_at) VALUES ('u1', 'a@example.com', 'A', 'admin', 'n', 'n')`,
  );
  run(
    `INSERT INTO media (id, filename, r2_key, mime_type, size, created_at) VALUES ('m1', 'a.jpg', 'k', 'image/jpeg', 1, 'n')`,
  );
  run(
    `INSERT INTO categories (id, slug, created_at) VALUES ('c1', 'news', 'n'), ('c2', 'empty', 'n')`,
  );
  run(`INSERT INTO tags (id, slug, created_at) VALUES ('t1', 'tips', 'n')`);
  // The shop plugin is opt-in (off by default); most of these tests
  // describe a store, so switch it on. See "shop plugin off" below.
  run(
    `INSERT INTO site_settings (key, value, updated_at) VALUES ('enabledPlugins', '["shop"]', 'n')`,
  );
});

function event(path: string, params: Record<string, string> = {}) {
  return {
    params,
    url: new URL(`https://site.example${path}`),
    platform: { env: { DB: d1 } },
    locals: { content: new D1ContentProvider(d1) },
  };
}

async function child(param: string) {
  const res = await (childGET as unknown as (e: unknown) => Promise<Response>)(
    event(`/sitemap-${param}.xml`, { locale: param }),
  );
  return { res, xml: await res.text() };
}

const entry = (xml: string, loc: string) =>
  xml.split("<url>").find((u) => u.includes(`<loc>${loc}</loc>`));

describe("child sitemap", () => {
  it("lists collections, live taxonomy, images and localized alternates", async () => {
    article("hello", {
      locales: ["en", "th"],
      categoryId: "c1",
      tagId: "t1",
      cover: "m1",
      updatedAt: T_NEW,
    });
    article("en-only", { locales: ["en"] });
    article("scheduled", { publishedAt: FUTURE, categoryId: "c2" });
    product("tee", ["en", "th"], { media: "m1" });
    product("en-tee", ["en"]);
    product("draft-tee", ["en"], { status: "draft" });
    run(
      `INSERT INTO shop_collections (id, slug, status, created_at, updated_at) VALUES ('k1', 'summer', 'active', ?, ?)`,
      T_OLD,
      T_OLD,
    );
    run(
      `INSERT INTO shop_collection_localizations (collection_id, locale, title) VALUES ('k1', 'en', 'Summer')`,
    );

    const { xml } = await child("en");
    const O = "https://site.example";
    expect(xml).toContain(`<loc>${O}/en/collections/summer</loc>`);
    expect(xml).toContain(`<loc>${O}/en/collections</loc>`);
    expect(xml).toContain(`<loc>${O}/en/products</loc>`);
    expect(xml).toContain(`<loc>${O}/en/blog?category=news</loc>`);
    expect(xml).toContain(`<loc>${O}/en/blog?tag=tips</loc>`);
    // Only scheduled (not yet live) articles in this category: left out.
    expect(xml).not.toContain("category=empty");
    expect(xml).not.toContain("draft-tee");
    expect(xml).not.toContain("/blog/scheduled");

    const tee = entry(xml, `${O}/en/products/tee`)!;
    expect(tee).toContain(`<image:loc>${O}/api/media/m1</image:loc>`);
    expect(tee).toContain(`hreflang="th" href="${O}/th/products/tee"`);
    const enTee = entry(xml, `${O}/en/products/en-tee`)!;
    expect(enTee).not.toContain('hreflang="th"');
    expect(entry(xml, `${O}/en/blog/hello`)).toContain(
      `<image:loc>${O}/api/media/m1</image:loc>`,
    );

    // Real lastmod: the newest live article, not "now".
    expect(entry(xml, `${O}/en/blog`)).toContain(`<lastmod>${T_NEW}</lastmod>`);
    expect(entry(xml, `${O}/en`)).toContain(`<lastmod>${T_NEW}</lastmod>`);
  });

  it("lists in a locale only what is localized in it", async () => {
    article("hello", { locales: ["en", "th"] });
    article("en-only", { locales: ["en"] });
    product("tee", ["en", "th"]);
    product("en-tee", ["en"]);
    const { xml } = await child("th");
    expect(xml).toContain("/th/blog/hello");
    expect(xml).toContain("/th/products/tee");
    expect(xml).not.toContain("en-only");
    expect(xml).not.toContain("/th/products/en-tee");
    // No collections in Thai: no collections index either.
    expect(xml).not.toContain("/th/collections");
  });

  it("pages past the cap instead of truncating", async () => {
    const insert = sqlite.prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
    );
    const loc = sqlite.prepare(
      `INSERT INTO shop_product_localizations (product_id, locale, title) VALUES (?, 'en', 'x')`,
    );
    sqlite.transaction(() => {
      for (let i = 0; i < PAGE_SIZE + 3; i++) {
        const id = `p${String(i).padStart(4, "0")}`;
        // Distinct updated_at so the order (newest first) is stable.
        insert.run(
          id,
          id,
          T_OLD,
          new Date(Date.parse(T_OLD) + i * 1000).toISOString(),
        );
        loc.run(id);
      }
    })();

    const page1 = await child("en");
    const page2 = await child("en-2");
    const count = (xml: string) =>
      (xml.match(/\/en\/products\/p\d{4}</g) ?? []).length;
    expect(count(page1.xml)).toBe(PAGE_SIZE);
    expect(count(page2.xml)).toBe(3);
    // Oldest three land on page 2.
    expect(page2.xml).toContain("/en/products/p0000<");
    await expect(child("en-3")).rejects.toMatchObject({ status: 404 });

    const res = await (
      indexGET as unknown as (e: unknown) => Promise<Response>
    )(event("/sitemap.xml"));
    const index = await res.text();
    expect(index).toContain("<loc>https://site.example/sitemap-en.xml</loc>");
    expect(index).toContain("<loc>https://site.example/sitemap-en-2.xml</loc>");
    expect(index).toContain("<loc>https://site.example/sitemap-th.xml</loc>");
    expect(index).not.toContain("sitemap-th-2.xml");
  });

  it("unknown locale or page 404s", async () => {
    await expect(child("fr")).rejects.toMatchObject({ status: 404 });
    await expect(child("en-1")).rejects.toMatchObject({ status: 404 });
  });
});

describe("shop plugin off", () => {
  const shopOff = () =>
    run(`DELETE FROM site_settings WHERE key = 'enabledPlugins'`);
  const seedShop = () => {
    product("tee", ["en", "th"], { media: "m1", updatedAt: T_NEW });
    run(
      `INSERT INTO shop_collections (id, slug, status, created_at, updated_at) VALUES ('k1', 'summer', 'active', ?, ?)`,
      T_OLD,
      T_OLD,
    );
    run(
      `INSERT INTO shop_collection_localizations (collection_id, locale, title) VALUES ('k1', 'en', 'Summer')`,
    );
  };

  it("lists no product or collection URL, and lists them again once switched on", async () => {
    article("hello", { locales: ["en"] });
    seedShop();
    shopOff();
    const off = (await child("en")).xml;
    expect(off).toContain("/en/blog/hello");
    expect(off).not.toContain("/products");
    expect(off).not.toContain("/collections");
    // The home lastmod no longer follows a (hidden) product update.
    expect(entry(off, "https://site.example/en")).not.toContain(T_NEW);

    // Switched on in Settings: next request, no redeploy.
    run(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('enabledPlugins', '["shop"]', 'n')`,
    );
    const on = (await child("en")).xml;
    expect(on).toContain("/en/products/tee");
    expect(on).toContain("/en/collections/summer");
  });

  it("does not page the sitemap index by a catalogue it does not list", async () => {
    const insert = sqlite.prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES (?, ?, 'active', ?, ?)`,
    );
    const loc = sqlite.prepare(
      `INSERT INTO shop_product_localizations (product_id, locale, title) VALUES (?, 'en', 'x')`,
    );
    sqlite.transaction(() => {
      for (let i = 0; i < PAGE_SIZE + 3; i++) {
        insert.run(`p${i}`, `p${i}`, T_OLD, T_OLD);
        loc.run(`p${i}`);
      }
    })();
    shopOff();
    const res = await (
      indexGET as unknown as (e: unknown) => Promise<Response>
    )(event("/sitemap.xml"));
    expect(await res.text()).not.toContain("sitemap-en-2.xml");
    await expect(child("en-2")).rejects.toMatchObject({ status: 404 });
  });

  it("IndexNow submits no product or collection URL", async () => {
    article("fresh", { updatedAt: "2026-05-01T10:00:00.000Z" });
    product("tee", ["en"], { updatedAt: "2026-05-01T10:00:00.000Z" });
    const fetchImpl = vi.fn(async () => new Response(null, { status: 202 }));
    await runIndexNowSweep({
      d1,
      origin: "https://s.example",
      key: "0123456789abcdef",
      locales: ["en"],
      shop: false,
      fetchImpl,
      now: new Date("2026-05-02T00:00:00.000Z"),
    });
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(body.urlList).toEqual(["https://s.example/en/blog/fresh"]);
  });
});

describe("IndexNow sweep", () => {
  const KEY = "0123456789abcdef";
  const ok = () => vi.fn(async () => new Response(null, { status: 202 }));

  it("does nothing without a key", async () => {
    const fetchImpl = ok();
    const out = await runIndexNowSweep({
      d1,
      origin: "https://s.example",
      key: undefined,
      locales: ["en", "th"],
      fetchImpl,
    });
    expect(out.skipped).toBe("no_key");
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("submits changes since the cursor and advances it on success only", async () => {
    article("fresh", {
      locales: ["en", "th"],
      updatedAt: "2026-05-01T10:00:00.000Z",
    });
    article("stale", { updatedAt: "2026-04-01T00:00:00.000Z" });
    // Saved long ago, went live after the cursor: counts as a change.
    article("went-live", {
      updatedAt: "2026-01-01T00:00:00.000Z",
      publishedAt: "2026-05-01T09:00:00.000Z",
    });
    product("tee", ["en"], { updatedAt: "2026-05-01T10:00:00.000Z" });
    run(
      `INSERT INTO site_settings (key, value, updated_at) VALUES ('seo.indexnow', ?, 'n')`,
      JSON.stringify({ lastRunAt: "2026-05-01T00:00:00.000Z" }),
    );

    const failing = vi.fn(async () => new Response("bad", { status: 500 }));
    const now = new Date("2026-05-02T00:00:00.000Z");
    const first = await runIndexNowSweep({
      d1,
      origin: "https://s.example",
      key: KEY,
      locales: ["en", "th"],
      fetchImpl: failing,
      now,
    });
    expect(first.status).toBe(500);

    const fetchImpl = ok();
    const second = await runIndexNowSweep({
      d1,
      origin: "https://s.example",
      key: KEY,
      locales: ["en", "th"],
      fetchImpl,
      now,
    });
    expect(second.since).toBe("2026-05-01T00:00:00.000Z"); // not advanced by the failure
    const body = JSON.parse(
      (fetchImpl.mock.calls[0] as unknown as [string, RequestInit])[1]
        .body as string,
    );
    expect(body.urlList.sort()).toEqual([
      "https://s.example/en/blog/fresh",
      "https://s.example/en/blog/went-live",
      "https://s.example/en/products/tee",
      "https://s.example/th/blog/fresh",
    ]);
    expect(body.keyLocation).toBe("https://s.example/indexnow-key.txt");

    const third = await runIndexNowSweep({
      d1,
      origin: "https://s.example",
      key: KEY,
      locales: ["en", "th"],
      fetchImpl,
      now: new Date("2026-05-03T00:00:00.000Z"),
    });
    expect(third.since).toBe(now.toISOString());
    expect(third.skipped).toBe("nothing_changed");
  });
});
