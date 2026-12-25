/**
 * Storefront search with synonyms, against real SQLite replaying the
 * real drizzle/*.sql chain (trigram FTS for both products and articles,
 * search_synonyms from 0050).
 *
 * Covers what only a real engine proves: Thai substring matches, English
 * matches, the 1–2 character fallbacks, and synonym expansion reaching
 * both indexes through the same helper the storefront loaders call.
 */
import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import { D1ContentProvider } from "$lib/server/content/providers/d1";
import { refreshProductIndex, searchProducts } from "$plugins/shop/search";
import {
  createSynonymGroup,
  deleteSynonymGroup,
  listSynonymGroups,
  loadSynonymGroups,
  storefrontQueryExpansions,
  updateSynonymGroup,
  SynonymInputError,
} from "./synonyms";

const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;

function applyMigrations(db: Database.Database): void {
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
}

/** Minimal D1 facade over better-sqlite3 for D1ContentProvider. */
function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (stmt.reader) {
      return { results: stmt.all(...params), success: true, meta: {} };
    }
    const info = stmt.run(...params);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async () =>
        (run(sql, params).results as Record<string, unknown>[])[0] ?? null,
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (s: D1PreparedStatement[]) =>
      Promise.all(s.map((x) => x.run())),
  } as unknown as D1Database;
}

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle>;
let content: D1ContentProvider;

function seedProduct(id: string, en: string, th?: string, desc = "") {
  sqlite
    .prepare(
      `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
       VALUES (?, ?, 'active', 'n', 'n')`,
    )
    .run(id, id);
  sqlite
    .prepare(
      `INSERT INTO shop_product_localizations (product_id, locale, title, description_markdown)
       VALUES (?, 'en', ?, ?)`,
    )
    .run(id, en, desc);
  if (th) {
    sqlite
      .prepare(
        `INSERT INTO shop_product_localizations (product_id, locale, title, description_markdown)
         VALUES (?, 'th', ?, '')`,
      )
      .run(id, th);
  }
}

function seedArticle(id: string, locale: string, title: string, body: string) {
  sqlite
    .prepare(
      `INSERT OR IGNORE INTO articles (id, slug, status, author_id, created_at, updated_at)
       VALUES (?, ?, 'published', 'u1', '2026-01-01', 'n')`,
    )
    .run(id, id);
  sqlite
    .prepare(
      `INSERT INTO article_localizations (id, article_id, locale, title, body)
       VALUES (?, ?, ?, ?, ?)`,
    )
    .run(`${id}-${locale}`, id, locale, title, body);
}

const articles = async (q: string, expansions: string[] = []) =>
  (
    await content.searchArticles(q, {
      onlyPublishedStatus: true,
      onlyPublished: true,
      expansions,
    })
  ).map((h) => `${h.articleId}:${h.locale}`);

const products = async (q: string, expansions: string[] = []) =>
  (await searchProducts(db, { query: q, locale: "en", expansions })).map(
    (h) => h.slug,
  );

beforeAll(() => {
  sqlite = new Database(":memory:");
  applyMigrations(sqlite);
  db = drizzle(sqlite);
  content = new D1ContentProvider(d1Shim(sqlite));
  sqlite.exec(`INSERT INTO users (id,email,name,role,created_at,updated_at)
    VALUES ('u1','a@b.c','A','admin','n','n')`);
});

beforeEach(async () => {
  sqlite.exec(`
    DELETE FROM search_synonyms;
    DELETE FROM article_localizations;
    DELETE FROM articles;
    DELETE FROM shop_product_localizations;
    DELETE FROM shop_products;
    DELETE FROM products_fts;
  `);
  seedProduct("rose-edp", "Rose Perfume 50ml", "น้ำหอมกลิ่นกุหลาบ");
  seedProduct("oud-oil", "Oud Oil", "น้ำมันอู้ด", "A deep fragrance oil.");
  seedProduct("candle", "Soy Candle", "เทียนหอม");
  for (const id of ["rose-edp", "oud-oil", "candle"]) {
    await refreshProductIndex(db, id);
  }
  seedArticle("guide", "th", "วิธีเลือกน้ำหอม", "เลือกน้ำหอมให้เหมาะกับอากาศร้อนชื้น");
  seedArticle(
    "guide",
    "en",
    "How to choose a perfume",
    "Pick for hot weather.",
  );
  seedArticle("care", "en", "Fragrance care", "Keep bottles out of the sun.");
  seedArticle("tea", "th", "ชาไทย", "ชาเย็นหวานมัน");
});

describe("article search (trigram)", () => {
  it("matches a Thai substring inside an unspaced Thai run", async () => {
    expect(await articles("อากาศร้อน")).toEqual(["guide:th"]);
    expect(await articles("น้ำหอม")).toEqual(["guide:th"]);
  });

  it("matches English words and substrings, case-insensitively", async () => {
    expect(await articles("PERFUME")).toEqual(["guide:en"]);
    expect(await articles("ragran")).toEqual(["care:en"]);
  });

  it("serves 1-2 character queries from a title scan", async () => {
    expect(await articles("ชา")).toEqual(["tea:th"]);
    expect(await articles("%")).toEqual([]);
  });
});

describe("synonym expansion reaches both indexes", () => {
  it("a Thai query finds English-only content via its synonyms", async () => {
    await createSynonymGroup(db, "น้ำหอม, perfume, fragrance");
    const ex = await storefrontQueryExpansions(db, "น้ำหอม");
    expect(ex).toEqual(["perfume", "fragrance"]);

    expect((await articles("น้ำหอม", ex)).sort()).toEqual(
      ["care:en", "guide:en", "guide:th"].sort(),
    );
    // Thai title matches, "perfume" matches rose, "fragrance" matches the
    // oud description.
    expect((await products("น้ำหอม", ex)).sort()).toEqual(
      ["oud-oil", "rose-edp"].sort(),
    );
    // Without expansion only the Thai-titled product matches.
    expect(await products("น้ำหอม")).toEqual(["rose-edp"]);
  });

  it("an English query finds Thai-only content", async () => {
    await createSynonymGroup(db, "tea\nชา");
    const ex = await storefrontQueryExpansions(db, "Tea");
    expect(ex).toEqual(["ชา"]);
    // "ชา" is 2 characters: below the trigram window, so it joins via the
    // title LIKE scan while "Tea" still goes through FTS.
    expect(await articles("Tea", ex)).toEqual(["tea:th"]);
  });

  it("a short query with a long synonym uses both paths", async () => {
    await createSynonymGroup(db, "ชา, candle");
    const ex = await storefrontQueryExpansions(db, "ชา");
    expect(await products("ชา", ex)).toEqual(["candle"]);
  });

  it("raw FTS syntax is not mixed with synonyms", async () => {
    expect(await articles('"perfume"', ["fragrance"])).toEqual(["guide:en"]);
  });

  it("expansions never duplicate hits", async () => {
    const hits = await articles("perfume", ["Perfume", "perfume"]);
    expect(hits).toEqual(["guide:en"]);
  });
});

describe("synonym storage", () => {
  it("creates, lists, updates and deletes groups", async () => {
    const g = await createSynonymGroup(db, "edp, eau de parfum");
    expect(await listSynonymGroups(db)).toMatchObject([
      { id: g.id, terms: ["edp", "eau de parfum"] },
    ]);
    await updateSynonymGroup(db, g.id, "edp, eau de parfum, parfum");
    expect((await loadSynonymGroups(db))[0]).toHaveLength(3);
    await deleteSynonymGroup(db, g.id);
    expect(await listSynonymGroups(db)).toEqual([]);
  });

  it("rejects a group with fewer than two distinct terms", async () => {
    await expect(createSynonymGroup(db, "perfume, Perfume")).rejects.toThrow(
      SynonymInputError,
    );
    await expect(
      updateSynonymGroup(db, "missing", "a, b"),
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("treats a missing table as no synonyms (pre-migration safety)", async () => {
    const bare = drizzle(new Database(":memory:"));
    expect(await loadSynonymGroups(bare)).toEqual([]);
    expect(await storefrontQueryExpansions(bare, "perfume")).toEqual([]);
  });
});
