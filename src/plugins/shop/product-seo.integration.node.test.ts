/**
 * Per-locale product/collection SEO (migration 0051) against real
 * SQLite: the backfill reproduces the old shared override on every
 * locale, and the service keeps or writes the new columns correctly.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ShopService } from "./service";

const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;
const files = readdirSync(MIGRATIONS_DIR)
  .filter((f) => f.endsWith(".sql"))
  .sort();

function apply(db: Database.Database, which: (f: string) => boolean) {
  for (const file of files.filter(which)) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
}

function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (stmt.reader) {
      return { results: stmt.all(...bound), success: true, meta: {} };
    }
    const info = stmt.run(...bound);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async (col?: string) => {
        const row =
          (run(sql, params).results as Record<string, unknown>[])[0] ?? null;
        return col && row ? row[col] : row;
      },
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

describe("migration 0051", () => {
  it("moves the old shared override onto the English row only", () => {
    const db = new Database(":memory:");
    apply(db, (f) => f < "0051");
    db.exec(`
      INSERT INTO shop_products (id, slug, status, seo_title, seo_description, created_at, updated_at)
        VALUES ('p1', 'tote', 'active', 'Shared title', 'Shared desc', 'n', 'n'),
               ('p2', 'pouch', 'active', NULL, NULL, 'n', 'n');
      INSERT INTO shop_product_localizations (product_id, locale, title) VALUES
        ('p1', 'en', 'Tote'), ('p1', 'th', 'กระเป๋า'), ('p2', 'en', 'Pouch');
      INSERT INTO shop_collections (id, slug, status, seo_title, created_at, updated_at)
        VALUES ('c1', 'bags', 'active', 'Bags title', 'n', 'n');
      INSERT INTO shop_collection_localizations (collection_id, locale, title)
        VALUES ('c1', 'en', 'Bags'), ('c1', 'th', 'กระเป๋า');
    `);
    apply(db, (f) => f.startsWith("0051"));
    expect(
      db
        .prepare(
          `SELECT product_id, locale, seo_title, seo_description FROM shop_product_localizations ORDER BY product_id, locale`,
        )
        .all(),
    ).toEqual([
      {
        product_id: "p1",
        locale: "en",
        seo_title: "Shared title",
        seo_description: "Shared desc",
      },
      {
        product_id: "p1",
        locale: "th",
        seo_title: null,
        seo_description: null,
      },
      {
        product_id: "p2",
        locale: "en",
        seo_title: null,
        seo_description: null,
      },
    ]);
    expect(
      db
        .prepare(
          `SELECT locale, seo_title, seo_description FROM shop_collection_localizations ORDER BY locale`,
        )
        .all(),
    ).toEqual([
      { locale: "en", seo_title: "Bags title", seo_description: null },
      { locale: "th", seo_title: null, seo_description: null },
    ]);
    expect(
      db.prepare(`SELECT noindex FROM shop_products ORDER BY id`).all(),
    ).toEqual([{ noindex: 0 }, { noindex: 0 }]);
  });
});

describe("ShopService per-locale SEO", () => {
  async function setup() {
    const db = new Database(":memory:");
    apply(db, () => true);
    const svc = new ShopService(d1Shim(db));
    const id = await svc.createProduct({
      status: "active",
      localizations: {
        en: {
          title: "Tote",
          seoTitle: " Canvas tote bag ",
          seoDescription: "",
        },
        th: { title: "กระเป๋า", seoTitle: "กระเป๋าผ้าแคนวาส" },
      },
      variants: [{ sku: "T-1", priceSatang: 45000, optionValueIds: [] }],
    });
    return { svc, id };
  }

  it("creates and hydrates per-locale overrides (trimmed, blank = null)", async () => {
    const { svc, id } = await setup();
    const p = await svc.getProduct(id);
    expect(p!.localizations.en).toMatchObject({
      seoTitle: "Canvas tote bag",
      seoDescription: null,
    });
    expect(p!.localizations.th.seoTitle).toBe("กระเป๋าผ้าแคนวาส");
    expect(p!.noindex).toBe(false);
  });

  it("a title-only upsert keeps the SEO overrides; explicit keys replace them", async () => {
    const { svc, id } = await setup();
    await svc.upsertLocalization(id, "th", { title: "กระเป๋าผ้า" });
    expect((await svc.getProduct(id))!.localizations.th.seoTitle).toBe(
      "กระเป๋าผ้าแคนวาส",
    );
    await svc.upsertLocalization(id, "th", {
      title: "กระเป๋าผ้า",
      seoTitle: "",
      seoDescription: "คำอธิบาย",
    });
    expect((await svc.getProduct(id))!.localizations.th).toMatchObject({
      seoTitle: null,
      seoDescription: "คำอธิบาย",
    });
  });

  it("stores the noindex flag", async () => {
    const { svc, id } = await setup();
    await svc.updateProduct(id, { noindex: true });
    expect((await svc.getProduct(id))!.noindex).toBe(true);
  });
});
