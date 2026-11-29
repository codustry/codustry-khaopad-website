/**
 * #203 — a filter must either APPLY or THROW, never be silently
 * ignored: a filter that quietly matches everything can leak drafts on
 * a page whose author believed they had filtered them out. Runs the
 * real QueryEngine (what registry.find() delegates to) against the
 * real migrations.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";
import { QueryEngine } from "./engine";
import { QueryError } from "./types";

const MIGRATIONS_DIR = new URL("../../../../../drizzle", import.meta.url)
  .pathname;

function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const stmt = db.prepare(sql);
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

let engine: QueryEngine;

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
      ('pub','published-one','published','u1','2026-01-01','n'),
      ('drf','draft-one','draft','u1','2026-01-02','n');
  `);
  engine = new QueryEngine(d1Shim(db), {
    supportedLocales: ["en", "th"],
    defaultLocale: "en",
  });
});

const ids = (r: { data: Array<Record<string, unknown>> }) =>
  r.data.map((e) => e.id).sort();

describe("filters apply or throw (#203)", () => {
  it("{ $eq } filters — the shape the engine's own routes use", async () => {
    expect(
      ids(
        await engine.find("articles", {
          filters: { status: { $eq: "published" } },
        }),
      ),
    ).toEqual(["pub"]);
  });

  it("a bare value is $eq", async () => {
    expect(
      ids(await engine.find("articles", { filters: { status: "draft" } })),
    ).toEqual(["drf"]);
  });

  it("$ne and $in apply", async () => {
    expect(
      ids(
        await engine.find("articles", {
          filters: { status: { $ne: "draft" } },
        }),
      ),
    ).toEqual(["pub"]);
    expect(
      ids(
        await engine.find("articles", {
          filters: { status: { $in: ["draft", "archived"] } },
        }),
      ),
    ).toEqual(["drf"]);
  });

  it("an unknown operator throws instead of matching everything", async () => {
    await expect(
      engine.find("articles", {
        filters: { status: { $equals: "published" } } as never,
      }),
    ).rejects.toMatchObject({ code: "UNKNOWN_OPERATOR" });
  });

  it("an unfilterable field throws", async () => {
    const err = await engine
      .find("articles", { filters: { body: "x" } })
      .catch((e) => e);
    expect(err).toBeInstanceOf(QueryError);
    expect(err.code).toBe("UNKNOWN_FIELD");
  });
});
