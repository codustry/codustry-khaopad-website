/**
 * Test-only helpers: a real SQLite database (better-sqlite3) with every
 * drizzle/*.sql migration replayed, exposed through a minimal
 * `D1Database` shim so production code that takes a D1 binding (e.g.
 * `D1ContentProvider`) can be exercised end to end.
 *
 * Never imported by application code.
 */
import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";

const MIGRATIONS_DIR = new URL("../../../../drizzle", import.meta.url).pathname;

export function applyMigrations(db: Database.Database): void {
  const files = readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  for (const file of files) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      const trimmed = stmt.trim();
      if (!trimmed) continue;
      try {
        db.exec(trimmed);
      } catch (err) {
        throw new Error(
          `Migration ${file} failed: ${(err as Error).message}\n\n${trimmed.slice(0, 300)}`,
          { cause: err },
        );
      }
    }
  }
}

/** Fresh in-memory database with all migrations and FKs enforced. */
export function migratedDatabase(): Database.Database {
  const db = new Database(":memory:");
  db.pragma("foreign_keys = ON");
  applyMigrations(db);
  return db;
}

/** Minimal D1Database over better-sqlite3 (prepare/bind/all/run/first/raw/batch). */
export function d1Shim(db: Database.Database): D1Database {
  const exec = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    return { stmt, bound };
  };
  const run = (sql: string, params: unknown[]) => {
    const { stmt, bound } = exec(sql, params);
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
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () => {
        const { stmt, bound } = exec(sql, params);
        if (!stmt.reader) {
          stmt.run(...bound);
          return [];
        }
        return stmt.raw(true).all(...bound);
      },
    }) as unknown as D1PreparedStatement;

  // D1 runs batches one at a time. Two concurrent callers (a webhook and
  // a poller racing in a test) must not interleave their BEGINs, so
  // batches queue behind each other here.
  let batchQueue: Promise<unknown> = Promise.resolve();
  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: (stmts: D1PreparedStatement[]) => {
      const next = batchQueue.then(async () => {
        // D1 batches are atomic: emulate with a transaction.
        db.exec("BEGIN");
        try {
          const out = [];
          for (const s of stmts) out.push(await s.all());
          db.exec("COMMIT");
          return out;
        } catch (err) {
          db.exec("ROLLBACK");
          throw err;
        }
      });
      batchQueue = next.catch(() => undefined);
      return next;
    },
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}
