/**
 * D1ContentProvider against real SQLite with every migration replayed
 * (better-sqlite3 behind a D1 shim). Covers:
 *   - slug redirects: rename-back loops and failed renames
 *   - admin title search: >100 matches (D1 bind ceiling) and LIKE escaping
 *   - articles_fts: renamed/deleted rows stop matching; Thai substrings match
 */
import type Database from "better-sqlite3";
import { beforeEach, describe, expect, it } from "vitest";
import { D1ContentProvider, escapeLike } from "./d1";
import { d1Shim, migratedDatabase } from "../../testing/sqlite-d1";

let sqlite: Database.Database;
let provider: D1ContentProvider;

beforeEach(() => {
  sqlite = migratedDatabase();
  sqlite
    .prepare(
      `INSERT INTO users (id, email, name, role, created_at, updated_at)
       VALUES ('u1', 'a@example.com', 'A', 'admin', 'n', 'n')`,
    )
    .run();
  provider = new D1ContentProvider(d1Shim(sqlite));
});

function create(
  title: string,
  extra: { th?: { title: string; excerpt?: string; body: string } } = {},
) {
  return provider.createArticle({
    authorId: "u1",
    status: "published",
    localizations: {
      en: { title, excerpt: "", body: `${title} body` },
      ...(extra.th ? { th: { excerpt: "", ...extra.th } } : {}),
    },
  });
}

function redirects() {
  return sqlite
    .prepare(`SELECT old_slug, new_slug FROM slug_redirects ORDER BY old_slug`)
    .all() as { old_slug: string; new_slug: string }[];
}

describe("slug redirects", () => {
  it("renaming back to an old slug never creates a self-redirect", async () => {
    const a = await create("Alpha");
    await provider.updateArticle(a.id, { slug: "beta" });
    await provider.updateArticle(a.id, { slug: "alpha" });
    expect(redirects()).toEqual([{ old_slug: "beta", new_slug: "alpha" }]);
    expect(await provider.resolveSlugRedirect("alpha")).toBeNull();

    await provider.updateArticle(a.id, { slug: "gamma" });
    expect(redirects()).toEqual([
      { old_slug: "alpha", new_slug: "gamma" },
      { old_slug: "beta", new_slug: "gamma" },
    ]);
    expect(await provider.resolveSlugRedirect("beta")).toBe("gamma");
  });

  it("a rename that fails on a taken slug leaves no redirect behind", async () => {
    const one = await create("One");
    await create("Two");
    await expect(
      provider.updateArticle(one.id, { slug: "two" }),
    ).rejects.toThrow();
    expect(redirects()).toEqual([]);

    await provider.updateArticle(one.id, { slug: "three" });
    expect(await provider.resolveSlugRedirect("one")).toBe("three");
  });

  it("an existing old→X row is re-pointed, not silently kept", async () => {
    const a = await create("First");
    await provider.updateArticle(a.id, { slug: "shared" });
    await provider.updateArticle(a.id, { slug: "first-final" });
    // "shared" is free again; another article takes it, then leaves it.
    const b = await create("Second");
    await provider.updateArticle(b.id, { slug: "shared" });
    expect(await provider.resolveSlugRedirect("shared")).toBeNull();
    await provider.updateArticle(b.id, { slug: "second-final" });
    expect(await provider.resolveSlugRedirect("shared")).toBe("second-final");
  });

  it("ignores self-redirect rows left by older versions", async () => {
    const a = await create("Loop");
    sqlite
      .prepare(
        `INSERT INTO slug_redirects (id, old_slug, new_slug, article_id, created_at)
         VALUES ('r', 'stale', 'stale', ?, 'n')`,
      )
      .run(a.id);
    expect(await provider.resolveSlugRedirect("stale")).toBeNull();
  });
});

describe("listArticles title search", () => {
  it("works with more than 100 matches (no per-id bind parameters)", async () => {
    for (let i = 0; i < 105; i++) await create(`Entry ${i}`);
    const res = await provider.listArticles({
      search: "e",
      page: 1,
      limit: 50,
    });
    expect(res.total).toBe(105);
    expect(res.items).toHaveLength(50);
    const page3 = await provider.listArticles({
      search: "e",
      page: 3,
      limit: 50,
    });
    expect(page3.items).toHaveLength(5);
  });

  it("treats % and _ literally", async () => {
    await create("Plain title");
    await create("100% organic");
    await create("snake_case tips");
    expect((await provider.listArticles({ search: "%" })).total).toBe(1);
    expect((await provider.listArticles({ search: "_" })).total).toBe(1);
    expect((await provider.listArticles({ search: "Plain" })).total).toBe(1);
  });

  it("escapeLike escapes the wildcard and escape characters", () => {
    expect(escapeLike("a%b_c\\d")).toBe("a\\%b\\_c\\\\d");
  });
});

describe("articles_fts", () => {
  it("drops old terms when a localization is updated or deleted", async () => {
    const a = await create("Banana split");
    expect(await provider.searchArticles("banana")).toHaveLength(1);

    await provider.updateArticle(a.id, {
      localizations: {
        en: { title: "Cherry pie", excerpt: "", body: "fresh" },
      },
    });
    expect(await provider.searchArticles("banana")).toHaveLength(0);
    expect(await provider.searchArticles("cherry")).toHaveLength(1);

    await provider.deleteArticle(a.id);
    expect(await provider.searchArticles("cherry")).toHaveLength(0);
    // The index still passes FTS5's own consistency check.
    expect(() =>
      sqlite.exec(
        `INSERT INTO articles_fts(articles_fts) VALUES('integrity-check')`,
      ),
    ).not.toThrow();
  });

  it("finds a Thai word inside an unspaced Thai run", async () => {
    await create("Fried rice", {
      th: { title: "ข้าวผัด", body: "ข้าวผัดกุ้งอร่อยมาก" },
    });
    const hits = await provider.searchArticles("กุ้ง", { locale: "th" });
    expect(hits).toHaveLength(1);
    expect(hits[0].locale).toBe("th");
  });

  it("falls back to a title LIKE scan for 1-2 character queries", async () => {
    await create("Go tips");
    await create("Rust tips");
    const hits = await provider.searchArticles("Go");
    expect(hits.map((h) => h.title)).toEqual(["Go tips"]);
  });

  it("does not throw on advanced syntax with the trigram tokenizer", async () => {
    await create("Khao pad recipe");
    await expect(provider.searchArticles("khao*")).resolves.toBeDefined();
    await expect(provider.searchArticles("khao OR rice")).resolves.toHaveLength(
      1,
    );
  });
});

describe("deleteNavigationItem", () => {
  async function menuWithShop() {
    const menu = await provider.createMenu({ key: "primary", label: "Main" });
    const item = (label: string, position: number, parentId?: string) =>
      provider.createNavigationItem({
        menuId: menu.id,
        parentId: parentId ?? null,
        position,
        labels: { en: label },
        kind: "custom",
        customUrl: `/${label.toLowerCase()}`,
      });
    const shop = await item("Shop", 0);
    const blog = await item("Blog", 1);
    const bags = await item("Bags", 1, shop.id);
    const hats = await item("Hats", 0, shop.id);
    return { menu, shop, blog, bags, hats };
  }

  function rows() {
    return sqlite
      .prepare(
        `SELECT id, parent_id, position FROM navigation_items
          ORDER BY coalesce(parent_id, ''), position`,
      )
      .all() as { id: string; parent_id: string | null; position: number }[];
  }

  it("moves sub-items to the top level, after the others, in their order", async () => {
    const { shop, blog, bags, hats } = await menuWithShop();
    await provider.deleteNavigationItem(shop.id);
    expect(rows()).toEqual([
      { id: blog.id, parent_id: null, position: 1 },
      { id: hats.id, parent_id: null, position: 2 },
      { id: bags.id, parent_id: null, position: 3 },
    ]);
  });

  it("leaves no item pointing at a deleted parent", async () => {
    const { shop } = await menuWithShop();
    await provider.deleteNavigationItem(shop.id);
    const dangling = sqlite
      .prepare(
        `SELECT count(*) AS n FROM navigation_items c
          WHERE c.parent_id IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM navigation_items p WHERE p.id = c.parent_id)`,
      )
      .get() as { n: number };
    expect(dangling.n).toBe(0);
  });

  it("deletes a leaf without touching the rest, and ignores an unknown id", async () => {
    const { shop, blog, bags, hats } = await menuWithShop();
    await provider.deleteNavigationItem(bags.id);
    await provider.deleteNavigationItem("missing");
    expect(rows()).toEqual([
      { id: shop.id, parent_id: null, position: 0 },
      { id: blog.id, parent_id: null, position: 1 },
      { id: hats.id, parent_id: shop.id, position: 0 },
    ]);
  });
});
