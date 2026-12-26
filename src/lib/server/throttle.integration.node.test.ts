import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimThrottleSlot } from "./throttle";
import type { ThrottleD1 } from "./auth/reset-throttle";

const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;

let sqlite: Database.Database;
let db: ThrottleD1;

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
  db = {
    prepare: (sql: string) => ({
      bind: (...args: unknown[]) => ({
        run: async () => {
          // D1 binds `?N` by number; better-sqlite3 wants plain `?`.
          const order = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
          const info = sqlite
            .prepare(sql.replace(/\?\d+/g, "?"))
            .run(...order.map((n) => args[n - 1]));
          return { meta: { changes: info.changes } };
        },
      }),
    }),
  };
});

describe("claimThrottleSlot (real SQL, migration 0033 table)", () => {
  const W = { max: 3, windowMs: 60_000 };

  it("allows `max` claims per window, then refuses until it expires", async () => {
    const warn = vi.spyOn(console, "warn");
    const t0 = 1_000_000;
    const got = [];
    for (let i = 0; i < 5; i++)
      got.push(await claimThrottleSlot(db, "k", W, t0 + i));
    expect(got).toEqual([true, true, true, false, false]);
    // Fixed window: still refused just before it ends, open after.
    expect(await claimThrottleSlot(db, "k", W, t0 + 59_999)).toBe(false);
    expect(await claimThrottleSlot(db, "k", W, t0 + 60_001)).toBe(true);
    expect(await claimThrottleSlot(db, "other", W, t0)).toBe(true);
    // Every decision came from the SQL, not from the fail-open path.
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it("fails open on a database error", async () => {
    const broken: ThrottleD1 = {
      prepare: () => {
        throw new Error("D1 down");
      },
    };
    const warn = console.warn;
    console.warn = () => {};
    try {
      expect(await claimThrottleSlot(broken, "k", W)).toBe(true);
    } finally {
      console.warn = warn;
    }
  });
});
