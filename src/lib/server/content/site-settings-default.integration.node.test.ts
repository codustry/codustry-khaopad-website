import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { migratedDatabase } from "../testing/sqlite-d1";

/**
 * #200: `site_settings.updated_at` was NOT NULL with no SQL default, so a
 * raw `INSERT INTO site_settings (key, value)` (seed scripts, `wrangler d1
 * execute`) failed. Migration 0042 rebuilds the table with a default.
 * Real migrations on in-memory SQLite.
 */
const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;
const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

function applyFiles(db: Database.Database, files: string[]) {
  for (const file of files) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt.trim());
    }
  }
}

describe("site_settings.updated_at default (0042)", () => {
  it("accepts a raw insert without updated_at, in toISOString() shape", () => {
    const db = migratedDatabase();
    db.prepare(
      `INSERT INTO site_settings (key, value) VALUES ('siteName', '"X"')
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run();
    const row = db
      .prepare(`SELECT value, updated_at FROM site_settings WHERE key = ?`)
      .get("siteName") as { value: string; updated_at: string };
    expect(row.value).toBe('"X"');
    expect(row.updated_at).toMatch(ISO_UTC);
    expect(Number.isNaN(Date.parse(row.updated_at))).toBe(false);
  });

  it("still rejects an explicit NULL", () => {
    const db = migratedDatabase();
    expect(() =>
      db
        .prepare(
          `INSERT INTO site_settings (key, value, updated_at) VALUES ('k', 'v', NULL)`,
        )
        .run(),
    ).toThrow(/NOT NULL/);
  });

  it("keeps every existing row when applied to a populated database", () => {
    const files = readdirSync(MIGRATIONS_DIR)
      .filter((f) => f.endsWith(".sql"))
      .sort();
    const idx = files.findIndex((f) => f.startsWith("0042_"));
    expect(idx).toBeGreaterThan(0);

    const db = new Database(":memory:");
    db.pragma("foreign_keys = ON");
    applyFiles(db, files.slice(0, idx));
    const rows = [
      ["siteName", '"Old site"', "2024-01-02T03:04:05.678Z"],
      ["defaultLocale", '"th"', "2025-06-07T08:09:10.111Z"],
      ["shop.tax", '{"enabled":true,"rate":7}', "2025-12-31T23:59:59.999Z"],
    ];
    const insert = db.prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)`,
    );
    for (const r of rows) insert.run(...r);

    applyFiles(db, files.slice(idx));

    expect(
      db
        .prepare(
          `SELECT key, value, updated_at FROM site_settings ORDER BY key`,
        )
        .raw()
        .all(),
    ).toEqual([...rows].sort((a, b) => a[0].localeCompare(b[0])));
    expect(db.pragma("foreign_key_check")).toEqual([]);
    expect(db.pragma("integrity_check", { simple: true })).toBe("ok");
    // The primary key survived the rebuild.
    expect(() =>
      insert.run("siteName", '"dup"', "2026-01-01T00:00:00.000Z"),
    ).toThrow(/UNIQUE|PRIMARY KEY/);
  });
});
