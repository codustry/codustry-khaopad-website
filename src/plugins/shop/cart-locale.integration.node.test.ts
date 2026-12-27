import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { CartService } from "./cart-service";

/** v5.1 SF-03: cart lines read in the page locale, English as fallback. */
const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;

/** Minimal D1Database shim over better-sqlite3 (same as checkout-start harness). */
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
let carts: CartService;
const NOW = "2026-12-26T10:00:00.000Z";

beforeEach(() => {
  sqlite = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) sqlite.exec(stmt);
    }
  }
  carts = new CartService(d1Shim(sqlite));
  const product = (id: string, titles: Record<string, string>) => {
    sqlite
      .prepare(
        `INSERT INTO shop_products (id, slug, status, created_at, updated_at)
         VALUES (?, ?, 'active', ?, ?)`,
      )
      .run(id, id, NOW, NOW);
    sqlite
      .prepare(
        `INSERT INTO shop_product_variants
           (id, product_id, status, title_cached, price_satang)
         VALUES (?, ?, 'active', 'Default', 10000)`,
      )
      .run(`var-${id}`, id);
    for (const [locale, title] of Object.entries(titles)) {
      sqlite
        .prepare(
          `INSERT INTO shop_product_localizations (product_id, locale, title)
           VALUES (?, ?, ?)`,
        )
        .run(id, locale, title);
    }
  };
  product("tee", { en: "Cotton Tee", th: "เสื้อยืดคอตตอน" });
  product("mug", { en: "Clay Mug" });
  sqlite
    .prepare(
      `INSERT INTO shop_carts (id, session_id, status, created_at, updated_at)
       VALUES ('cart-1', 'sess-1', 'open', ?, ?)`,
    )
    .run(NOW, NOW);
  for (const [i, v] of ["var-tee", "var-mug"].entries()) {
    sqlite
      .prepare(
        `INSERT INTO shop_cart_items
           (id, cart_id, variant_id, quantity, price_satang_at_add, added_at)
         VALUES (?, 'cart-1', ?, 1, 10000, ?)`,
      )
      .run(`item-${i}`, v, NOW);
  }
});

describe("CartService.listCartItems locale", () => {
  it("uses the page locale's title and falls back to English", async () => {
    const lines = await carts.listCartItems("cart-1", "th");
    const byVariant = Object.fromEntries(
      lines.map((l) => [l.variantId, l.productTitle]),
    );
    expect(byVariant["var-tee"]).toBe("เสื้อยืดคอตตอน");
    expect(byVariant["var-mug"]).toBe("Clay Mug");
  });

  it("defaults to English", async () => {
    const lines = await carts.listCartItems("cart-1");
    expect(lines.find((l) => l.variantId === "var-tee")?.productTitle).toBe(
      "Cotton Tee",
    );
  });
});
