import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { D1ContentProvider } from "./providers/d1";

/**
 * Public form and comment rate limits are enforced by ONE statement
 * (INSERT … SELECT … WHERE count < max), so a parallel burst cannot all
 * read "under the limit" before any of them writes. Real migrations on
 * in-memory SQLite behind an async D1 shim — the shim yields between
 * statements, which is exactly where a check-then-act limit leaks.
 */
const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;

function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const stmt = db.prepare(sql);
    if (stmt.reader) {
      return { results: stmt.all(...params), success: true, meta: {} };
    }
    const info = stmt.run(...params);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => (await tick(), run(sql, params)),
      run: async () => (await tick(), run(sql, params)),
      first: async () => {
        await tick();
        return (
          (run(sql, params).results as Record<string, unknown>[])[0] ?? null
        );
      },
      raw: async () => {
        await tick();
        return (run(sql, params).results as Record<string, unknown>[]).map(
          (r) => Object.values(r),
        );
      },
    }) as unknown as D1PreparedStatement;
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (s: D1PreparedStatement[]) =>
      Promise.all(s.map((x) => x.run())),
  } as unknown as D1Database;
}

let sqlite: Database.Database;
let content: D1ContentProvider;
const LIMIT = { max: 3, windowSeconds: 60 };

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
  sqlite
    .prepare(
      `INSERT INTO forms (id, key, label, fields, success_messages, enabled, created_at, updated_at)
       VALUES ('f1', 'contact', 'Contact', '[]', '{}', 1, '2026-01-01', '2026-01-01')`,
    )
    .run();
  // Comments reference an article, which references its author.
  sqlite.pragma("foreign_keys = OFF");
  sqlite
    .prepare(
      `INSERT INTO articles (id, slug, author_id, status, created_at, updated_at)
       VALUES ('a1', 'hello', 'u1', 'published', '2026-01-01', '2026-01-01')`,
    )
    .run();
  sqlite.pragma("foreign_keys = ON");
  content = new D1ContentProvider(d1Shim(sqlite));
});

const count = (table: string) =>
  (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number })
    .n;

describe("createFormSubmissionWithinLimit", () => {
  it("admits exactly `max` of a parallel burst from one IP", async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        content.createFormSubmissionWithinLimit(
          { formId: "f1", data: { n: String(i) }, ipHash: "ip-a" },
          LIMIT,
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(count("form_submissions")).toBe(3);
    // The rows are complete records.
    const ok = results.find(Boolean)!;
    expect(ok.formId).toBe("f1");
    expect(ok.status).toBe("new");
  });

  it("the old count-then-insert pattern over-admits the same burst", async () => {
    // Pins that the test above is meaningful with this shim.
    const results = await Promise.all(
      Array.from({ length: 10 }, async (_, i) => {
        const n = await content.countRecentSubmissions("f1", "ip-b", 60);
        if (n >= 3) return null;
        return content.createFormSubmission({
          formId: "f1",
          data: { n: String(i) },
          ipHash: "ip-b",
        });
      }),
    );
    expect(results.filter(Boolean).length).toBeGreaterThan(3);
  });

  it("counts per IP and per form, and ignores rows outside the window", async () => {
    for (let i = 0; i < 3; i++) {
      await content.createFormSubmissionWithinLimit(
        { formId: "f1", data: {}, ipHash: "ip-c" },
        LIMIT,
      );
    }
    expect(
      await content.createFormSubmissionWithinLimit(
        { formId: "f1", data: {}, ipHash: "ip-c" },
        LIMIT,
      ),
    ).toBeNull();
    expect(
      await content.createFormSubmissionWithinLimit(
        { formId: "f1", data: {}, ipHash: "ip-d" },
        LIMIT,
      ),
    ).not.toBeNull();
    sqlite
      .prepare(
        `UPDATE form_submissions SET submitted_at = '2000-01-01T00:00:00.000Z' WHERE ip_hash = 'ip-c'`,
      )
      .run();
    expect(
      await content.createFormSubmissionWithinLimit(
        { formId: "f1", data: {}, ipHash: "ip-c" },
        LIMIT,
      ),
    ).not.toBeNull();
  });

  it("always inserts when there is no IP hash", async () => {
    for (let i = 0; i < 5; i++) {
      expect(
        await content.createFormSubmissionWithinLimit(
          { formId: "f1", data: {} },
          LIMIT,
        ),
      ).not.toBeNull();
    }
  });
});

describe("createCommentWithinLimit", () => {
  it("admits exactly `max` of a parallel burst and stores pending rows", async () => {
    const results = await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        content.createCommentWithinLimit(
          {
            articleId: "a1",
            authorName: `n${i}`,
            authorEmail: "a@b.co",
            body: "hi",
            ipHash: "ip-a",
          },
          LIMIT,
        ),
      ),
    );
    expect(results.filter(Boolean)).toHaveLength(3);
    expect(count("comments")).toBe(3);
    const ok = results.find(Boolean)!;
    expect(ok.status).toBe("pending");
    expect(ok.articleId).toBe("a1");
  });
});
