/**
 * Public `?q=` input reaches FTS5 MATCH. Malformed FTS5 syntax must give
 * results or an empty list, never throw (a thrown error was a 500 on
 * /blog). Runs the real D1ContentProvider against the real migrations.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { D1ContentProvider, quoteFtsTerms } from "./d1";

const MIGRATIONS_DIR = new URL("../../../../../drizzle", import.meta.url)
  .pathname;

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

let provider: D1ContentProvider;

beforeAll(() => {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
  db.exec(`
    INSERT INTO users (id,email,name,role,created_at,updated_at) VALUES
      ('u1','a@b.c','A','admin','n','n');
    INSERT INTO articles (id,slug,status,author_id,created_at,updated_at) VALUES
      ('a1','khao-pad','published','u1','2026-01-01','n');
    INSERT INTO article_localizations (id,article_id,locale,title,body) VALUES
      ('l1','a1','en','Khao pad recipe','Fried rice and more rice');
  `);
  provider = new D1ContentProvider(d1Shim(db));
});

const search = (q: string) =>
  provider.searchArticles(q, { onlyPublishedStatus: true });

describe("searchArticles with malformed FTS5 syntax", () => {
  it("plain and valid advanced queries still match", async () => {
    expect((await search("fried rice")).map((h) => h.articleId)).toEqual([
      "a1",
    ]);
    expect((await search("khao*")).map((h) => h.articleId)).toEqual(["a1"]);
    expect((await search("rice OR noodles")).length).toBe(1);
  });

  it("never throws on syntax FTS5 rejects", async () => {
    for (const q of [
      '"',
      '"unterminated',
      "a AND",
      "NOT",
      "NEAR(",
      "rice AND",
      "(rice",
      "***",
      'rice" OR "',
    ]) {
      await expect(search(q), q).resolves.toBeInstanceOf(Array);
    }
  });

  it("falls back to the quoted terms, so the words still match", async () => {
    // "rice AND" → "rice" "AND": both words are in the body.
    expect((await search("rice AND")).map((h) => h.articleId)).toEqual(["a1"]);
    // "rice NOT" → "rice" "NOT": "not" is not, so no match (and no throw).
    expect((await search("rice NOT")).map((h) => h.articleId)).toEqual([]);
    expect((await search('"rice')).map((h) => h.articleId)).toEqual(["a1"]);
    expect((await search("(fried")).map((h) => h.articleId)).toEqual(["a1"]);
  });
});

describe("quoteFtsTerms", () => {
  it("quotes every term, keeps a trailing * prefix, drops quotes and parens", () => {
    expect(quoteFtsTerms("foo AND")).toBe('"foo" "AND"');
    expect(quoteFtsTerms('"unbalanced')).toBe('"unbalanced"');
    expect(quoteFtsTerms("NEAR( khao*")).toBe('"NEAR" "khao"*');
    expect(quoteFtsTerms('" * **')).toBeNull();
  });
});
