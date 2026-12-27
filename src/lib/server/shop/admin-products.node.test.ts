import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import { ShopService } from "$plugins/shop/service";
import {
  addProductsToCollection,
  filterProductRows,
  loadProductIndex,
  membersInOrder,
  parseProductListQuery,
  productCollectionIds,
  productViewCounts,
  setProductCollections,
} from "./admin-products";

/**
 * The products index and collection membership against real SQLite
 * with the real migrations (same d1Shim harness as the product editor
 * integration test).
 */
const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;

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

let sqlite: Database.Database;
let d1: D1Database;
let svc: ShopService;
let teeId: string;
let honeyId: string;

function addCollection(id: string, kind: "manual" | "smart", title: string) {
  const now = new Date().toISOString();
  sqlite
    .prepare(
      `INSERT INTO shop_collections (id, slug, status, kind, created_at, updated_at) VALUES (?, ?, 'active', ?, ?, ?)`,
    )
    .run(id, id, kind, now, now);
  sqlite
    .prepare(
      `INSERT INTO shop_collection_localizations (collection_id, locale, title) VALUES (?, 'en', ?)`,
    )
    .run(id, title);
}

beforeEach(async () => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  d1 = d1Shim(sqlite);
  svc = new ShopService(d1);
  teeId = await svc.createProduct({
    status: "active",
    vendor: "Studio",
    localizations: { en: { title: "Classic Tee" }, th: { title: "เสื้อยืด" } },
    options: [
      {
        name: "Size",
        position: 1,
        values: [
          { id: "ov_s", value: "S" },
          { id: "ov_m", value: "M" },
        ],
      },
    ],
    variants: [
      {
        sku: "TEE-S",
        priceSatang: 19900,
        optionValueIds: ["ov_s"],
        initialOnHand: 3,
      },
      {
        sku: "TEE-M",
        priceSatang: 21900,
        optionValueIds: ["ov_m"],
        initialOnHand: 20,
      },
    ],
  });
  honeyId = await svc.createProduct({
    status: "draft",
    localizations: { en: { title: "Wildflower Honey" } },
    variants: [
      {
        sku: "HONEY",
        priceSatang: 35000,
        optionValueIds: [],
        initialOnHand: 0,
      },
    ],
  });
  addCollection("col_manual", "manual", "Home");
  addCollection("col_other", "manual", "Gifts");
  addCollection("col_smart", "smart", "Smart");
});

describe("loadProductIndex", () => {
  it("summarises variants, stock, price and languages per product", async () => {
    const rows = await loadProductIndex(drizzle(d1));
    const tee = rows.find((r) => r.id === teeId)!;
    expect(tee).toMatchObject({
      title: "Classic Tee",
      variantCount: 2,
      priceFromSatang: 19900,
      tracked: true,
      available: 23,
      lowVariants: 1,
      inStock: true,
      hasThai: true,
    });
    const honey = rows.find((r) => r.id === honeyId)!;
    expect(honey).toMatchObject({
      inStock: false,
      hasThai: false,
      available: 0,
    });
  });

  it("titles rows in the admin's locale, falling back to English", async () => {
    const rows = await loadProductIndex(drizzle(d1), "th");
    expect(rows.find((r) => r.id === teeId)?.title).toBe("เสื้อยืด");
    // No Thai title: the English one, never blank.
    expect(rows.find((r) => r.id === honeyId)?.title).toBeTruthy();
    expect(rows.find((r) => r.id === honeyId)?.title).not.toBe("");
  });

  it("filters by status, stock, language, vendor and SKU search; counts tabs", async () => {
    const rows = await loadProductIndex(drizzle(d1));
    const q = (s: string) =>
      filterProductRows(
        rows,
        parseProductListQuery(new URLSearchParams(s)),
      ).map((r) => r.id);
    expect(q("status=draft")).toEqual([honeyId]);
    expect(q("stock=out")).toEqual([honeyId]);
    expect(q("stock=low")).toEqual([teeId]);
    expect(q("lang=missing_th")).toEqual([honeyId]);
    expect(q("vendor=Studio")).toEqual([teeId]);
    expect(q("q=tee-m")).toEqual([teeId]);
    expect(q("stock=bogus").sort()).toEqual([teeId, honeyId].sort());
    expect(productViewCounts(rows)).toEqual({
      all: 2,
      active: 1,
      draft: 1,
      archived: 0,
    });
  });
});

describe("collection membership", () => {
  it("sets one product's manual collections without touching smart ones or other products", async () => {
    const db = drizzle(d1);
    await addProductsToCollection(db, "col_manual", [honeyId]);
    const r1 = await setProductCollections(db, teeId, [
      "col_manual",
      "col_smart",
    ]);
    expect(r1).toEqual({ added: ["col_manual"], removed: [] });
    expect(await productCollectionIds(db, teeId)).toEqual(["col_manual"]);
    // Joins at the end of the collection.
    const pos = sqlite
      .prepare(
        `SELECT product_id, position FROM shop_collection_products WHERE collection_id = 'col_manual' ORDER BY position`,
      )
      .all() as Array<{ product_id: string }>;
    expect(pos.map((p) => p.product_id)).toEqual([honeyId, teeId]);

    const r2 = await setProductCollections(db, teeId, ["col_other"]);
    expect(r2).toEqual({ added: ["col_other"], removed: ["col_manual"] });
    expect(await productCollectionIds(db, honeyId)).toEqual(["col_manual"]);
  });

  it("bulk-adds only new, real products and refuses smart collections", async () => {
    const db = drizzle(d1);
    expect(
      await addProductsToCollection(db, "col_manual", [teeId, honeyId, "nope"]),
    ).toBe(2);
    expect(await addProductsToCollection(db, "col_manual", [teeId])).toBe(0);
    expect(await addProductsToCollection(db, "col_smart", [teeId])).toBeNull();
  });
});

describe("collection editor member order", () => {
  it("lists members by stored position, not by product id", () => {
    const rows = [
      { productId: "a_daypack", position: 1 },
      { productId: "b_notebook", position: 3 },
      { productId: "z_tote", position: 0 },
      { productId: "c_pouch", position: 2 },
    ];
    expect(membersInOrder(rows).map((r) => r.productId)).toEqual([
      "z_tote",
      "a_daypack",
      "c_pouch",
      "b_notebook",
    ]);
    // The input is not reordered in place.
    expect(rows[0].productId).toBe("a_daypack");
  });

  it("breaks equal positions by product id, so the order is stable", () => {
    expect(
      membersInOrder([
        { productId: "b", position: 0 },
        { productId: "a", position: 0 },
      ]).map((r) => r.productId),
    ).toEqual(["a", "b"]);
  });

  it("an untouched save keeps the storefront order", () => {
    // The editor seeds its hidden productIds inputs from memberIds, and
    // the save action numbers them 0..n-1 in posted order.
    const src = readFileSync(
      new URL(
        "../../../routes/(admin)/admin/shop/collections/[id]/+page.server.ts",
        import.meta.url,
      ),
      "utf8",
    );
    expect(src).toMatch(
      /const ordered = membersInOrder\(members\);\s+const memberIds = ordered\.map/,
    );
  });
});
