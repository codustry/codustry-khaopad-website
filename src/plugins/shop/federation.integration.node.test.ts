/**
 * setRefs against real SQLite: an untouched save must leave the stored
 * rows byte-identical, and an edit must keep the rows it didn't touch.
 */
import { beforeEach, describe, expect, it } from "vitest";
import type Database from "better-sqlite3";
import { setRefs } from "./federation";
import { d1Shim, migratedDatabase } from "$lib/server/testing/sqlite-d1";

let db: Database.Database;
let d1: D1Database;
const snapshot = () =>
  db
    .prepare(
      `SELECT * FROM shop_article_product_refs WHERE article_id = 'a1' ORDER BY position`,
    )
    .all();

beforeEach(() => {
  db = migratedDatabase();
  d1 = d1Shim(db);
  db.exec(`PRAGMA foreign_keys = OFF;`);
  db.exec(`
    INSERT INTO shop_article_product_refs
      (article_id, product_id, ref_kind, position, created_at, created_by)
    VALUES
      ('a1', 'p3', 'featured',  0, '2026-01-01T00:00:00.000Z', 'u-old'),
      ('a1', 'p1', 'mentioned', 2, '2026-01-02T00:00:00.000Z', NULL);
  `);
});

describe("setRefs on SQLite", () => {
  it("untouched save in catalogue order writes nothing", async () => {
    const before = snapshot();
    const r = await setRefs(d1, {
      articleId: "a1",
      refs: [
        { productId: "p1", refKind: "mentioned" },
        { productId: "p3", refKind: "featured" },
      ],
      createdBy: "u-new",
    });
    expect(r.changed).toBe(false);
    expect(snapshot()).toEqual(before);
  });

  it("adding one ref keeps the others' order and created_at", async () => {
    await setRefs(d1, {
      articleId: "a1",
      refs: [
        { productId: "p1", refKind: "mentioned" },
        { productId: "p2", refKind: "promoted" },
        { productId: "p3", refKind: "featured" },
      ],
      createdBy: "u-new",
    });
    const rows = snapshot() as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.product_id)).toEqual(["p3", "p1", "p2"]);
    expect(rows[0].created_at).toBe("2026-01-01T00:00:00.000Z");
    expect(rows[0].created_by).toBe("u-old");
    expect(rows[1].created_at).toBe("2026-01-02T00:00:00.000Z");
    expect(rows[1].created_by).toBeNull();
    expect(rows[2].created_by).toBe("u-new");
  });
});
