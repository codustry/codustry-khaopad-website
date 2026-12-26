/**
 * Registry demo seed — Phase 2 proof, and the source-agnostic import
 * path (#68 / task "portability requirement").
 *
 * Loads a small relational catalog **from an external JSON file** into
 * the collection registry, using only the public `RegistryService` API.
 * That is the point: the importer is a thin, swappable script, not part
 * of the engine. A Strapi export, a CSV, or another CMS's dump can be
 * scripted the same way — write a different reader, call the same
 * methods.
 *
 * There is nothing client-specific in the engine. `brand`, `productLine`
 * and `variant` below are just example USER collections defined through
 * the registry, exactly as any other site would define its own.
 *
 * Usage:
 *   pnpm tsx scripts/seed-registry-demo.ts                 # local D1
 *   pnpm tsx scripts/seed-registry-demo.ts --remote
 *   pnpm tsx scripts/seed-registry-demo.ts --file ./my.json
 *
 * The JSON shape is documented in `fixtures/registry-demo.json`. The
 * fixture is validated before anything is written (missing or duplicate
 * keys, ids that would collide, duplicate slugs, unknown collections or
 * relation targets), and the summary reports rows counted in the
 * database afterwards, not the length of the input. See
 * `src/lib/server/seed/registry-fixture.ts`.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  countRowsSql,
  parseCountOutput,
  seedId as idFor,
  validateFixture,
} from "../src/lib/server/seed/registry-fixture";

const args = process.argv.slice(2);
const remote = args.includes("--remote");
const fileArg = args.indexOf("--file");
const fixturePath = resolve(
  fileArg >= 0 && args[fileArg + 1]
    ? args[fileArg + 1]
    : "scripts/fixtures/registry-demo.json",
);
const dbName = process.env.D1_DB_NAME ?? "khaopad-db";

const validation = validateFixture(
  JSON.parse(readFileSync(fixturePath, "utf8")),
);
if (!validation.ok) {
  console.error(`Fixture ${fixturePath} is invalid; nothing was written:`);
  for (const error of validation.errors) console.error(`  - ${error}`);
  process.exit(1);
}
const fixture = validation.fixture;

/**
 * Run SQL through wrangler.
 *
 * This script talks SQL rather than importing RegistryService because it
 * runs in Node, outside the Worker — there is no D1 binding here. It
 * mirrors what the service does; the HTTP admin API (Phase 4) is the
 * path that uses the service directly.
 *
 * Uses execFileSync with an argument array, never a shell string, so
 * fixture content cannot be interpreted as shell syntax.
 */
function exec(sql: string, json = false): string {
  return execFileSync(
    "npx",
    [
      "wrangler",
      "d1",
      "execute",
      dbName,
      remote ? "--remote" : "--local",
      "--command",
      sql,
      ...(json ? ["--json"] : []),
    ],
    { stdio: ["ignore", "pipe", "inherit"], encoding: "utf8" },
  );
}

/** Count how many of `ids` exist in `table`. */
function countRows(
  table: "entries" | "entry_relations",
  ids: readonly string[],
): number {
  return countRowsSql(table, ids).reduce(
    (sum, sql) => sum + parseCountOutput(exec(sql, true)),
    0,
  );
}

/** SQLite string literal — doubles embedded single quotes. */
function lit(value: unknown): string {
  if (value === null || value === undefined) return "NULL";
  if (typeof value === "number") return String(value);
  if (typeof value === "boolean") return value ? "1" : "0";
  return `'${String(value).replace(/'/g, "''")}'`;
}

const NOW = "2026-07-30T00:00:00.000Z";

console.log(`Seeding registry demo from ${fixturePath} → ${dbName}`);

// ── Collections + fields
for (const collection of fixture.collections) {
  const cid = idFor("col", collection.apiId);
  exec(
    `INSERT OR REPLACE INTO collections
       (id, api_id, kind, labels_json, draft_publish, localized, system, description, created_by, created_at, updated_at)
     VALUES (${lit(cid)}, ${lit(collection.apiId)}, ${lit(collection.kind ?? "collection")},
             NULL, 1, ${collection.localized === false ? 0 : 1}, 0, NULL, NULL,
             ${lit(NOW)}, ${lit(NOW)})`,
  );

  collection.fields.forEach((field, position) => {
    const fid = idFor("fld", `${collection.apiId}_${field.apiId}`);
    exec(
      `INSERT OR REPLACE INTO collection_fields
         (id, collection_id, api_id, type, labels_json, required, localized,
          "unique", promoted, config_json, position, created_at, updated_at)
       VALUES (${lit(fid)}, ${lit(cid)}, ${lit(field.apiId)}, ${lit(field.type)},
               NULL, ${field.required ? 1 : 0}, ${field.localized ? 1 : 0},
               ${field.unique ? 1 : 0}, ${field.promoted ? 1 : 0},
               ${lit(JSON.stringify(field.config ?? {}))}, ${position},
               ${lit(NOW)}, ${lit(NOW)})`,
    );
  });
  console.log(
    `  collection ${collection.apiId} (${collection.fields.length} fields)`,
  );
}

// ── Entries. Rows first, then edges, so a relation can point at an
// entry defined later in the fixture. Keys and ids were resolved (and
// checked for collisions) by validateFixture.
for (const entry of fixture.entries) {
  const id = entry.id;
  const cid = idFor("col", entry.collection);
  const status = entry.status ?? "published";
  exec(
    `INSERT OR REPLACE INTO entries
       (id, collection_id, slug, status, published_at, data_json, created_by, created_at, updated_at)
     VALUES (${lit(id)}, ${lit(cid)}, ${lit(entry.slug ?? null)}, ${lit(status)},
             ${status === "published" ? lit(NOW) : "NULL"},
             ${lit(JSON.stringify(entry.data ?? {}))}, NULL, ${lit(NOW)}, ${lit(NOW)})`,
  );

  for (const [locale, values] of Object.entries(entry.localizations ?? {})) {
    exec(
      `INSERT OR REPLACE INTO entry_localizations
         (id, entry_id, locale, data_json, created_at, updated_at)
       VALUES (${lit(`${id}_${locale}`)}, ${lit(id)}, ${lit(locale)},
               ${lit(JSON.stringify(values))}, ${lit(NOW)}, ${lit(NOW)})`,
    );
  }
}

for (const edge of fixture.edges) {
  exec(
    `INSERT OR REPLACE INTO entry_relations
       (id, entry_id, field_api_id, target_entry_id, position, created_at)
     VALUES (${lit(edge.id)}, ${lit(edge.entryId)},
             ${lit(edge.fieldApiId)}, ${lit(edge.targetId)}, ${edge.position}, ${lit(NOW)})`,
  );
}

// ── Promotions
//
// A `promoted` registry row on its own does nothing: the VIRTUAL
// generated column and its index are real DDL. In the Worker that
// happens through PromotionService; here we issue the equivalent SQL so
// a seeded database is actually queryable on those fields rather than
// merely claiming to be.
//
// Mirrors PromotionService.promote(): VIRTUAL (the only kind SQLite can
// add to an existing table), and the index paired with collection_id so
// it serves "filter within one collection".
let promotedCount = 0;
for (const collection of fixture.collections) {
  for (const field of collection.fields) {
    if (!field.promoted) continue;
    if (field.localized) {
      // Localized promotions live on entry_localizations; the demo has
      // none, and silently promoting to the wrong table would be worse
      // than skipping with a warning.
      console.warn(
        `  ! skipping promotion of localized ${collection.apiId}.${field.apiId} (not needed by this fixture)`,
      );
      continue;
    }
    // Must match PromotionService.promotedColumnName exactly, including
    // the DOUBLE-underscore separator — a single one would be ambiguous
    // between `a_b`+`c` and `a`+`b_c`. Both halves are validated with the
    // same no-consecutive-underscore rule as assertValidApiId before any
    // interpolation into DDL.
    const safe = /^[a-z](?:_?[a-z0-9])*$/;
    if (!safe.test(collection.apiId) || !safe.test(field.apiId)) {
      throw new Error(
        `Unsafe identifier for promotion: ${collection.apiId}.${field.apiId}`,
      );
    }
    const column = `q_${collection.apiId}__${field.apiId}`;
    const sqlType =
      field.type === "number"
        ? "REAL"
        : field.type === "boolean"
          ? "INTEGER"
          : "TEXT";
    try {
      exec(
        `ALTER TABLE entries ADD COLUMN ${column} ${sqlType} ` +
          `AS (json_extract(data_json, '$.${field.apiId}')) VIRTUAL`,
      );
    } catch {
      // Already promoted by a previous run — ALTER TABLE ADD COLUMN has
      // no IF NOT EXISTS, so this is the idempotency path.
    }
    exec(
      `CREATE INDEX IF NOT EXISTS idx_${column} ON entries(collection_id, ${column})`,
    );
    promotedCount++;
  }
}

// ── Verify. Count what is actually in the database rather than echoing
// the size of the input, so the summary cannot claim rows that a
// constraint (or a REPLACE) quietly dropped.
const entryRows = countRows(
  "entries",
  fixture.entries.map((e) => e.id),
);
const edgeRows = countRows(
  "entry_relations",
  fixture.edges.map((e) => e.id),
);

console.log(
  `  ${entryRows} entries, ${edgeRows} relation edges, ` +
    `${promotedCount} promoted columns (counted in the database)`,
);

if (entryRows !== fixture.entries.length || edgeRows !== fixture.edges.length) {
  console.error(
    `Mismatch: the fixture has ${fixture.entries.length} entries and ` +
      `${fixture.edges.length} relation edges, but the database holds ` +
      `${entryRows} and ${edgeRows} of them.`,
  );
  process.exit(1);
}

console.log(
  `Done. Try:\n` +
    `  GET /api/public/entries/${fixture.collections[0]?.apiId}?populate=*&locale=en`,
);
