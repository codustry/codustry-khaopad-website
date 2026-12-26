import type Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/d1";
import { beforeEach, describe, expect, it } from "vitest";
import * as schema from "$lib/server/content/schema";
import { deleteUserAccount } from "./delete-user";
import { d1Shim, migratedDatabase } from "../testing/sqlite-d1";

let sqlite: Database.Database;
let db: ReturnType<typeof drizzle<typeof schema>>;

beforeEach(() => {
  sqlite = migratedDatabase();
  db = drizzle(d1Shim(sqlite), { schema });
  sqlite
    .prepare(
      `INSERT INTO users (id, email, name, role, created_at, updated_at)
       VALUES ('ed', 'ed@example.com', 'Ed', 'editor', 'n', 'n')`,
    )
    .run();
});

function addMedia() {
  sqlite
    .prepare(
      `INSERT INTO media (id, r2_key, filename, mime_type, size, uploaded_by, created_at)
       VALUES ('m1', 'k1', 'a.png', 'image/png', 1, 'ed', 'n')`,
    )
    .run();
}

describe("deleteUserAccount", () => {
  it("removes a user who only uploaded media and keeps the file", async () => {
    addMedia();
    expect(await deleteUserAccount(db, "ed")).toEqual({ ok: true });
    expect(
      sqlite.prepare(`SELECT id FROM users WHERE id='ed'`).get(),
    ).toBeUndefined();
    expect(
      sqlite.prepare(`SELECT uploaded_by FROM media WHERE id='m1'`).get(),
    ).toEqual({
      uploaded_by: null,
    });
  });

  it("names the content that blocks the delete", async () => {
    addMedia();
    sqlite
      .prepare(
        `INSERT INTO articles (id, slug, author_id, status, created_at, updated_at)
         VALUES ('a1', 'one', 'ed', 'draft', 'n', 'n')`,
      )
      .run();
    const res = await deleteUserAccount(db, "ed");
    expect(res).toMatchObject({ ok: false, status: 400 });
    expect(!res.ok && res.error).toMatch(/1 article\b/);
    // Nothing was changed.
    expect(
      sqlite.prepare(`SELECT uploaded_by FROM media WHERE id='m1'`).get(),
    ).toEqual({
      uploaded_by: "ed",
    });
  });
});
