import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { ShopService, ShopValidationError } from "./service";

/**
 * Product gallery (0057) against REAL SQLite with the real migrations
 * (same d1Shim harness as product-editor.integration.node.test.ts).
 *
 * The invariant under test: `shop_products.featured_media_id` always
 * equals the gallery's first image, through every write path, and
 * positions stay 0..n-1.
 */
const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;

/** Minimal D1Database shim over better-sqlite3, enough for Drizzle's d1 driver. */
function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (/^\s*(select|pragma)/i.test(sql) || /returning/i.test(sql)) {
      const results = stmt.all(...bound);
      return { results, success: true, meta: {} };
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
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

function migrated(): Database.Database {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
  return db;
}

let sqlite: Database.Database;
let svc: ShopService;
let productId: string;

function seedMedia(...ids: string[]) {
  const stmt = sqlite.prepare(
    `INSERT INTO media (id, filename, r2_key, mime_type, size, created_at) VALUES (?, ?, ?, 'image/jpeg', 1, '2026-12-25T00:00:00Z')`,
  );
  for (const id of ids) stmt.run(id, `${id}.jpg`, `r2/${id}`);
}

function rows(id = productId) {
  return sqlite
    .prepare(
      `SELECT media_id, position, alt FROM shop_product_media WHERE product_id = ? ORDER BY position`,
    )
    .all(id) as Array<{
    media_id: string;
    position: number;
    alt: string | null;
  }>;
}

function featured(id = productId): string | null {
  return (
    sqlite
      .prepare(`SELECT featured_media_id AS f FROM shop_products WHERE id = ?`)
      .get(id) as { f: string | null }
  ).f;
}

beforeEach(async () => {
  sqlite = migrated();
  svc = new ShopService(d1Shim(sqlite));
  seedMedia("m1", "m2", "m3", "m4");
  productId = await svc.createProduct({
    status: "active",
    localizations: { en: { title: "Linen Shirt" } },
    variants: [{ sku: "LS-1", priceSatang: 99000, optionValueIds: [] }],
  });
});

describe("migration 0057", () => {
  it("backfills each featured image as the first gallery image", () => {
    const db = new Database(":memory:");
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const run = (file: string) => {
      const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
      for (const stmt of sql.split("--> statement-breakpoint")) {
        if (stmt.trim()) db.exec(stmt);
      }
    };
    files.filter((f) => f < "0057").forEach(run);
    db.exec(`INSERT INTO shop_products (id, slug, status, featured_media_id, created_at, updated_at)
      VALUES ('p1', 'one', 'active', 'mx', 'now', 'now'), ('p2', 'two', 'active', NULL, 'now', 'now')`);
    files.filter((f) => f >= "0057").forEach(run);
    expect(
      db
        .prepare(
          `SELECT product_id, media_id, position FROM shop_product_media`,
        )
        .all(),
    ).toEqual([{ product_id: "p1", media_id: "mx", position: 0 }]);
  });
});

describe("gallery writes", () => {
  it("adds several images in order; the first becomes featured", async () => {
    await svc.addProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2", alt: "Back" },
      { mediaId: "m3" },
    ]);
    expect(rows()).toEqual([
      { media_id: "m1", position: 0, alt: null },
      { media_id: "m2", position: 1, alt: "Back" },
      { media_id: "m3", position: 2, alt: null },
    ]);
    expect(featured()).toBe("m1");
    // Adding one that is already there neither moves nor duplicates it.
    await svc.addProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m4" },
    ]);
    expect(rows().map((r) => r.media_id)).toEqual(["m1", "m2", "m3", "m4"]);
  });

  it("reorders, and the new first image becomes featured", async () => {
    await svc.setProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2" },
      { mediaId: "m3" },
    ]);
    await svc.reorderProductMedia(productId, ["m3", "m1", "m2"]);
    expect(rows().map((r) => [r.media_id, r.position])).toEqual([
      ["m3", 0],
      ["m1", 1],
      ["m2", 2],
    ]);
    expect(featured()).toBe("m3");
    const hydrated = await svc.listProductMedia(productId);
    expect(hydrated.map((h) => h.mediaId)).toEqual(["m3", "m1", "m2"]);
  });

  it("refuses a reorder that drops, repeats or invents an image", async () => {
    await svc.setProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2" },
    ]);
    for (const bad of [
      ["m1"],
      ["m1", "m1"],
      ["m1", "m2", "m3"],
      ["m1", "m4"],
    ]) {
      await expect(
        svc.reorderProductMedia(productId, bad),
      ).rejects.toBeInstanceOf(ShopValidationError);
    }
    expect(rows().map((r) => r.media_id)).toEqual(["m1", "m2"]);
  });

  it("removes an image and compacts positions; removing the last clears featured", async () => {
    await svc.setProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2" },
      { mediaId: "m3" },
    ]);
    await svc.removeProductMedia(productId, "m1");
    expect(rows().map((r) => [r.media_id, r.position])).toEqual([
      ["m2", 0],
      ["m3", 1],
    ]);
    expect(featured()).toBe("m2");
    await svc.removeProductMedia(productId, "m2");
    await svc.removeProductMedia(productId, "m3");
    expect(rows()).toEqual([]);
    expect(featured()).toBeNull();
  });

  it("set featured moves an image to the front, adding it when missing", async () => {
    await svc.setProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2" },
    ]);
    await svc.setFeaturedMedia(productId, "m2");
    expect(rows().map((r) => r.media_id)).toEqual(["m2", "m1"]);
    await svc.setFeaturedMedia(productId, "m4");
    expect(rows().map((r) => r.media_id)).toEqual(["m4", "m2", "m1"]);
    expect(featured()).toBe("m4");
  });

  it("rejects duplicates and media that are not in the library", async () => {
    await expect(
      svc.setProductMedia(productId, [{ mediaId: "m1" }, { mediaId: "m1" }]),
    ).rejects.toThrow(/twice/);
    await expect(
      svc.setProductMedia(productId, [{ mediaId: "nope" }]),
    ).rejects.toThrow(/media library/);
    expect(rows()).toEqual([]);
  });

  it("keeps an image the product already references even if the library lost it", async () => {
    await svc.setProductMedia(productId, [
      { mediaId: "m1" },
      { mediaId: "m2" },
    ]);
    sqlite.prepare(`DELETE FROM media WHERE id = 'm1'`).run();
    await svc.setProductMedia(productId, [
      { mediaId: "m2" },
      { mediaId: "m1" },
    ]);
    expect(rows().map((r) => r.media_id)).toEqual(["m2", "m1"]);
  });

  it("keeps the gallery in step with direct featured writes", async () => {
    const withImage = await svc.createProduct({
      localizations: { en: { title: "Wool Scarf" } },
      featuredMediaId: "m3",
      variants: [{ priceSatang: 50000, optionValueIds: [] }],
    });
    expect(rows(withImage).map((r) => r.media_id)).toEqual(["m3"]);
    await svc.setProductMedia(withImage, [
      { mediaId: "m3" },
      { mediaId: "m1" },
    ]);
    await svc.updateProduct(withImage, { featuredMediaId: "m1" });
    expect(rows(withImage).map((r) => r.media_id)).toEqual(["m1", "m3"]);
    expect(featured(withImage)).toBe("m1");
    await svc.updateProduct(withImage, { featuredMediaId: null });
    expect(rows(withImage).map((r) => r.media_id)).toEqual(["m3"]);
    expect(featured(withImage)).toBe("m3");
  });

  it("goes with the product when it is deleted", async () => {
    sqlite.pragma("foreign_keys = ON");
    await svc.setProductMedia(productId, [{ mediaId: "m1" }]);
    await svc.deleteProduct(productId);
    expect(rows()).toEqual([]);
  });
});
