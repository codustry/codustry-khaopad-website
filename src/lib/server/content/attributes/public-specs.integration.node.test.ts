import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { AttributeService } from "./service";

/**
 * The public specs API must only expose what a visitor could see:
 * published, already-live entries and active shop products/variants.
 * Runs the real service against the real migrations.
 */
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
      first: async (col?: string) => {
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.run())),
  } as unknown as D1Database;
}

let service: AttributeService;

const FUTURE = "2999-01-01T00:00:00.000Z";
const PAST = "2020-01-01T00:00:00.000Z";

beforeEach(async () => {
  const sqlite = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  sqlite.exec(`
    INSERT INTO collections (id, api_id, created_at, updated_at)
      VALUES ('c1', 'specs', 'n', 'n');
    INSERT INTO entries (id, collection_id, slug, status, published_at, created_at, updated_at) VALUES
      ('e_pub',   'c1', 'pub',   'published', '${PAST}',   'n', 'n'),
      ('e_null',  'c1', 'nul',   'published', NULL,        'n', 'n'),
      ('e_sched', 'c1', 'sched', 'published', '${FUTURE}', 'n', 'n'),
      ('e_draft', 'c1', 'draft', 'draft',     NULL,        'n', 'n'),
      ('e_arch',  'c1', 'arch',  'archived',  '${PAST}',   'n', 'n');
    INSERT INTO shop_products (id, slug, status, created_at, updated_at) VALUES
      ('p_act',   'act',   'active',   'n', 'n'),
      ('p_draft', 'pdraft', 'draft',   'n', 'n'),
      ('p_arch',  'parch', 'archived', 'n', 'n');
    INSERT INTO shop_product_variants (id, product_id, status, title_cached, price_satang) VALUES
      ('v_ok',      'p_act',   'active',   'ok', 100),
      ('v_arch',    'p_act',   'archived', 'a',  100),
      ('v_inactive_product', 'p_draft', 'active', 'b', 100);
  `);
  service = new AttributeService(d1Shim(sqlite), {
    supportedLocales: ["en", "th"],
    defaultLocale: "en",
  });
  await service.createAttribute({ key: "size_ml", dataType: "number" });
  for (const [type, id] of [
    ["entry", "e_pub"],
    ["entry", "e_null"],
    ["entry", "e_sched"],
    ["entry", "e_draft"],
    ["entry", "e_arch"],
    ["shop_product", "p_act"],
    ["shop_product", "p_draft"],
    ["shop_product", "p_arch"],
    ["shop_variant", "v_ok"],
    ["shop_variant", "v_arch"],
    ["shop_variant", "v_inactive_product"],
    ["internal_thing", "secret"],
  ] as const) {
    await service.setValue(type, id, "size_ml", { kind: "number", value: 50 });
  }
});

describe("publicEntityIds", () => {
  it("entries: published and live only (null publishedAt counts as live)", async () => {
    expect(
      await service.publicEntityIds("entry", [
        "e_draft",
        "e_pub",
        "e_sched",
        "e_arch",
        "e_null",
        "missing",
      ]),
    ).toEqual(["e_pub", "e_null"]);
  });

  it("shop products and variants: active only", async () => {
    expect(
      await service.publicEntityIds("shop_product", [
        "p_act",
        "p_draft",
        "p_arch",
      ]),
    ).toEqual(["p_act"]);
    expect(
      await service.publicEntityIds("shop_variant", [
        "v_ok",
        "v_arch",
        "v_inactive_product",
      ]),
    ).toEqual(["v_ok"]);
  });

  it("other entity types see nothing", async () => {
    expect(await service.publicEntityIds("internal_thing", ["secret"])).toEqual(
      [],
    );
    expect(await service.publicEntityIds("__proto__", ["x"])).toEqual([]);
  });
});

describe("facet publicOnly", () => {
  const ids = (rows: { entityType: string; entityId: string }[]) =>
    rows.map((r) => `${r.entityType}:${r.entityId}`).sort();

  it("drops drafts, scheduled, inactive and non-public types", async () => {
    const rows = await service.facet(
      "size_ml",
      { kind: "range", min: 1 },
      { publicOnly: true },
    );
    expect(ids(rows)).toEqual([
      "entry:e_null",
      "entry:e_pub",
      "shop_product:p_act",
      "shop_variant:v_ok",
    ]);
  });

  it("combines with an entity type filter", async () => {
    const rows = await service.facet(
      "size_ml",
      { kind: "range", min: 1 },
      { publicOnly: true, entityType: "shop_product" },
    );
    expect(ids(rows)).toEqual(["shop_product:p_act"]);
  });

  it("without publicOnly (admin use) still sees everything", async () => {
    const rows = await service.facet("size_ml", { kind: "range", min: 1 });
    expect(rows).toHaveLength(12);
  });
});
