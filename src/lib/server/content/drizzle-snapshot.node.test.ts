/**
 * Keeps `pnpm db:generate` usable.
 *
 * drizzle-kit diffs `schema.ts` (the only schema in drizzle.config.ts)
 * against the NEWEST snapshot in drizzle/meta/, and numbers the new file
 * `last journal idx + 1`. When the snapshots stopped at 0010 while the
 * migrations went on to 0035, `db:generate` would have re-emitted
 * CREATE TABLE for every table added since, and numbered the result to
 * collide with an existing migration. These tests fail as soon as either
 * drifts again, with the fix in the message.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import * as schema from "./schema";

// The CommonJS build: drizzle-kit's ESM `api.mjs` does a dynamic
// `require("fs")`, which fails under vitest.
const { generateSQLiteDrizzleJson, generateSQLiteMigration } = createRequire(
  import.meta.url,
)("drizzle-kit/api") as typeof import("drizzle-kit/api");

const DRIZZLE = new URL("../../../../drizzle", import.meta.url).pathname;
const META = join(DRIZZLE, "meta");

const journal = JSON.parse(
  readFileSync(join(META, "_journal.json"), "utf8"),
) as { entries: Array<{ idx: number; tag: string }> };

const prefix = (name: string) => Number(name.slice(0, 4));

describe("drizzle journal", () => {
  it("numbers every entry by its file prefix, so the next one is fresh", () => {
    for (const e of journal.entries) {
      expect(e.idx, `journal entry ${e.tag}`).toBe(prefix(e.tag));
    }
  });

  it("lists every migration file exactly once", () => {
    const files = readdirSync(DRIZZLE)
      .filter((f) => f.endsWith(".sql"))
      .map((f) => f.replace(/\.sql$/, ""))
      .sort();
    expect(journal.entries.map((e) => e.tag).sort()).toEqual(files);
    const prefixes = files.map(prefix);
    expect(new Set(prefixes).size).toBe(prefixes.length);
  });
});

describe("drizzle snapshot", () => {
  it("matches schema.ts (run `pnpm db:generate` after a schema change)", async () => {
    const snapshots = readdirSync(META)
      .filter((f) => f.endsWith("_snapshot.json"))
      .sort();
    const latest = JSON.parse(
      readFileSync(join(META, snapshots[snapshots.length - 1]), "utf8"),
    );
    const current = await generateSQLiteDrizzleJson(
      schema as Record<string, unknown>,
      latest.id,
    );
    const statements = await generateSQLiteMigration(latest, current);
    expect(
      statements,
      "schema.ts differs from the newest drizzle/meta snapshot. Run " +
        "`pnpm db:generate` (or `pnpm db:generate --custom --name <x>` " +
        "for a hand-written migration) — see docs/CONTENT-MODEL.md.",
    ).toEqual([]);
  }, 30_000);
});
