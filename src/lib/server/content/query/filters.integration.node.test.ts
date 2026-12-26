/**
 * #203 — a filter must either APPLY or THROW, never be silently
 * ignored: a filter that quietly matches everything can leak drafts on
 * a page whose author believed they had filtered them out. Runs the
 * real QueryEngine (what registry.find() delegates to) against the
 * real migrations.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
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
let db: Database.Database;

beforeAll(() => {
  db = new Database(":memory:");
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

describe("$contains matches %, _ and \\ literally", () => {
  beforeAll(() => {
    db.exec(`
      INSERT INTO articles (id,slug,status,author_id,created_at,updated_at) VALUES
        ('pct','fifty-50%-off','review','u1','2026-01-03','n'),
        ('und','a_b','review','u1','2026-01-04','n'),
        ('dsh','a-b','review','u1','2026-01-05','n'),
        ('bsl','back\\slash','review','u1','2026-01-06','n');
    `);
  });
  afterAll(() => {
    db.exec(`DELETE FROM articles WHERE id IN ('pct','und','dsh','bsl')`);
  });

  const contains = async (term: string) =>
    ids(
      await engine.find("articles", {
        filters: { slug: { $contains: term } },
      }),
    );

  it("a literal % matches only rows containing %", async () => {
    expect(await contains("50%")).toEqual(["pct"]);
  });

  it("a literal _ is not a single-character wildcard", async () => {
    expect(await contains("a_b")).toEqual(["und"]);
  });

  it("a literal backslash matches", async () => {
    expect(await contains("k\\s")).toEqual(["bsl"]);
  });
});

describe("hostile query shapes are 400s, not 500s or pollution", () => {
  it("an out-of-range page is an INVALID_PARAM QueryError", async () => {
    for (const page of [Infinity, 1e20]) {
      await expect(engine.find("articles", { page })).rejects.toMatchObject({
        code: "INVALID_PARAM",
      });
    }
  });

  it("prototype names are not fields or relations", async () => {
    await expect(
      engine.find("articles", { sort: ["constructor"] }),
    ).rejects.toBeInstanceOf(QueryError);
    const populate = Object.create(null);
    populate.toString = true;
    await expect(engine.find("articles", { populate })).rejects.toMatchObject({
      code: "UNKNOWN_RELATION",
    });
  });

  it("an inherited `populate` on a spec is ignored", async () => {
    // A spec whose prototype carries `populate` (what a polluted
    // Object.prototype looks like) must populate one level only.
    const populate = Object.create(null);
    populate.category = Object.create({ populate: { nope: true } });
    await expect(engine.find("articles", { populate })).resolves.toBeTruthy();
  });
});
