/**
 * Pure helpers for `scripts/seed-registry-demo.ts` (#201).
 *
 * The registry fixture is JSON read at runtime, so the TypeScript types
 * below are never checked against it. Every row is written with
 * `INSERT OR REPLACE`, which means two fixture rows that resolve to the
 * same id (or the same `(collection_id, slug)` pair, which is a UNIQUE
 * index) silently overwrite each other. `validateFixture` catches all of
 * that before a single statement runs, and names the offending entry.
 *
 * Rules:
 *
 * - An entry's key is `key`, or `slug` when `key` is omitted. A fixture
 *   with no relations therefore needs no `key` at all.
 * - Every entry must end up with a key, and keys are unique across the
 *   fixture (relations refer to them, and the row id is derived from
 *   them).
 * - The derived ids must be unique too: `seedId()` keeps ids readable and
 *   stable across runs, so `a-b` and `a_b` both become `a_b`. Such a pair
 *   is an error, not a silent overwrite.
 * - `(collection, slug)` must be unique, because the database enforces it
 *   by deleting the older row under `INSERT OR REPLACE`.
 * - Entries name a collection defined in the same fixture, and relations
 *   name keys defined in the same fixture.
 */

export interface FixtureField {
  apiId: string;
  type: string;
  required?: boolean;
  localized?: boolean;
  unique?: boolean;
  promoted?: boolean;
  config?: unknown;
}

export interface FixtureCollection {
  apiId: string;
  kind?: "collection" | "single" | "component";
  localized?: boolean;
  fields: FixtureField[];
}

export interface FixtureEntry {
  /**
   * Local key used to wire relations within the fixture. Optional: it
   * defaults to `slug`.
   */
  key?: string;
  collection: string;
  slug?: string;
  status?: "draft" | "published";
  data?: Record<string, unknown>;
  localizations?: Record<string, Record<string, unknown>>;
  /** Values are fixture keys, resolved to real entry ids on insert. */
  relations?: Record<string, string[]>;
}

export interface Fixture {
  collections: FixtureCollection[];
  entries: FixtureEntry[];
}

/** An entry after validation: its key and row id are known. */
export interface ResolvedEntry extends FixtureEntry {
  key: string;
  id: string;
}

export interface ResolvedFixture {
  collections: FixtureCollection[];
  entries: ResolvedEntry[];
  /** fixture key -> entry row id */
  entryIds: Map<string, string>;
  /** Relation edges in insert order, with their row ids. */
  edges: ResolvedEdge[];
}

export interface ResolvedEdge {
  id: string;
  entryId: string;
  fieldApiId: string;
  targetId: string;
  position: number;
}

export type FixtureValidation =
  { ok: true; fixture: ResolvedFixture } | { ok: false; errors: string[] };

/**
 * Deterministic ids so re-running the seed is idempotent. Readable and
 * unchanged from earlier releases (existing seeded rows keep their ids);
 * because it is lossy, callers must reject collisions — see
 * `validateFixture`.
 */
export function seedId(kind: string, key: string): string {
  return `seed_${kind}_${key}`.replace(/[^a-zA-Z0-9_]/g, "_").slice(0, 60);
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

const nonEmptyString = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

/** Human label for an entry in error text. */
function describe(index: number, entry: unknown): string {
  const e = isObject(entry) ? entry : {};
  const parts = [`entries[${index}]`];
  if (nonEmptyString(e.collection)) parts.push(`collection "${e.collection}"`);
  if (nonEmptyString(e.slug)) parts.push(`slug "${e.slug}"`);
  return parts.join(", ");
}

/**
 * Check a parsed fixture before anything is written. Returns every
 * problem found, not just the first, so one run is enough to fix a file.
 */
export function validateFixture(input: unknown): FixtureValidation {
  const errors: string[] = [];
  if (!isObject(input)) {
    return { ok: false, errors: ["fixture must be a JSON object"] };
  }
  const collections = input.collections;
  const entries = input.entries ?? [];
  if (!Array.isArray(collections)) {
    errors.push(`fixture "collections" must be an array`);
  }
  if (!Array.isArray(entries)) {
    errors.push(`fixture "entries" must be an array`);
  }
  if (errors.length) return { ok: false, errors };

  // ── Collections and fields: their ids are derived the same lossy way.
  const collectionIds = new Map<string, string>(); // seed id -> apiId
  const collectionApiIds = new Set<string>();
  const fieldIds = new Map<string, string>(); // seed id -> "col.field"
  (collections as unknown[]).forEach((raw, i) => {
    if (!isObject(raw) || !nonEmptyString(raw.apiId)) {
      errors.push(`collections[${i}] is missing "apiId"`);
      return;
    }
    const apiId = raw.apiId;
    const cid = seedId("col", apiId);
    const clash = collectionIds.get(cid);
    if (clash !== undefined) {
      errors.push(
        clash === apiId
          ? `collections[${i}]: duplicate collection "${apiId}"`
          : `collections[${i}]: collection "${apiId}" and "${clash}" both map to id "${cid}"`,
      );
    } else {
      collectionIds.set(cid, apiId);
    }
    collectionApiIds.add(apiId);

    if (!Array.isArray(raw.fields)) {
      errors.push(`collection "${apiId}": "fields" must be an array`);
      return;
    }
    (raw.fields as unknown[]).forEach((field, j) => {
      if (!isObject(field) || !nonEmptyString(field.apiId)) {
        errors.push(`collection "${apiId}": fields[${j}] is missing "apiId"`);
        return;
      }
      if (!nonEmptyString(field.type)) {
        errors.push(
          `collection "${apiId}": field "${field.apiId}" is missing "type"`,
        );
      }
      const label = `${apiId}.${field.apiId}`;
      const fid = seedId("fld", `${apiId}_${field.apiId}`);
      const other = fieldIds.get(fid);
      if (other !== undefined) {
        errors.push(
          other === label
            ? `collection "${apiId}": duplicate field "${field.apiId}"`
            : `field "${label}" and "${other}" both map to id "${fid}"`,
        );
      } else {
        fieldIds.set(fid, label);
      }
    });
  });

  // ── Entries: key, id and (collection, slug) must all be unique.
  const resolved: ResolvedEntry[] = [];
  const entryIds = new Map<string, string>(); // key -> id
  const keyOwner = new Map<string, number>(); // key -> index
  const idOwner = new Map<string, { index: number; key: string }>();
  const slugOwner = new Map<string, number>(); // "col\0slug" -> index

  (entries as unknown[]).forEach((raw, i) => {
    const where = describe(i, raw);
    if (!isObject(raw)) {
      errors.push(`${where} must be an object`);
      return;
    }
    if (!nonEmptyString(raw.collection)) {
      errors.push(`${where} is missing "collection"`);
    } else if (!collectionApiIds.has(raw.collection)) {
      errors.push(
        `${where}: collection "${raw.collection}" is not defined in this fixture`,
      );
    }
    if (raw.key !== undefined && !nonEmptyString(raw.key)) {
      errors.push(`${where}: "key" must be a non-empty string`);
      return;
    }
    if (
      raw.slug !== undefined &&
      raw.slug !== null &&
      !nonEmptyString(raw.slug)
    ) {
      errors.push(`${where}: "slug" must be a non-empty string`);
      return;
    }
    const key =
      (raw.key as string | undefined) ?? (raw.slug as string | undefined);
    if (!nonEmptyString(key)) {
      errors.push(
        `${where} has neither "key" nor "slug"; one is needed to give the entry a stable id`,
      );
      return;
    }

    const prev = keyOwner.get(key);
    if (prev !== undefined) {
      errors.push(
        `${where}: key "${key}" is already used by ${describe(prev, (entries as unknown[])[prev])}` +
          (raw.key === undefined
            ? ` (key defaults to slug; add an explicit "key")`
            : ""),
      );
      return;
    }
    keyOwner.set(key, i);

    const id = seedId("ent", key);
    const sameId = idOwner.get(id);
    if (sameId !== undefined) {
      errors.push(
        `${where}: key "${key}" and key "${sameId.key}" (entries[${sameId.index}]) both map to id "${id}"; rename one`,
      );
      return;
    }
    idOwner.set(id, { index: i, key });

    if (nonEmptyString(raw.collection) && nonEmptyString(raw.slug)) {
      const slugKey = `${raw.collection}\0${raw.slug}`;
      const other = slugOwner.get(slugKey);
      if (other !== undefined) {
        errors.push(
          `${where}: slug "${raw.slug}" is already used in collection "${raw.collection}" by entries[${other}]`,
        );
      } else {
        slugOwner.set(slugKey, i);
      }
    }

    entryIds.set(key, id);
    resolved.push({ ...(raw as unknown as FixtureEntry), key, id });
  });

  // ── Relations: shape, and every target key must exist.
  const edges: ResolvedEdge[] = [];
  const edgeOwner = new Map<string, string>(); // edge id -> label
  for (const entry of resolved) {
    if (entry.relations === undefined) continue;
    if (!isObject(entry.relations)) {
      errors.push(`entry "${entry.key}": "relations" must be an object`);
      continue;
    }
    for (const [field, targets] of Object.entries(entry.relations)) {
      if (!Array.isArray(targets)) {
        errors.push(
          `entry "${entry.key}" relation "${field}" must be an array of keys`,
        );
        continue;
      }
      targets.forEach((target: unknown, position) => {
        const targetId =
          typeof target === "string" ? entryIds.get(target) : undefined;
        if (targetId === undefined) {
          errors.push(
            `entry "${entry.key}" relation "${field}" references unknown key ${JSON.stringify(target)}`,
          );
          return;
        }
        const id = `${entry.id}_${field}_${position}`;
        const label = `${entry.key}.${field}[${position}]`;
        const other = edgeOwner.get(id);
        if (other !== undefined) {
          errors.push(
            `relation ${label} and ${other} both map to id "${id}"; rename a key or field`,
          );
          return;
        }
        edgeOwner.set(id, label);
        edges.push({
          id,
          entryId: entry.id,
          fieldApiId: field,
          targetId,
          position,
        });
      });
    }
  }

  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    fixture: {
      collections: collections as FixtureCollection[],
      entries: resolved,
      entryIds,
      edges,
    },
  };
}

/**
 * Build `SELECT count(*)` statements that count which of `ids` exist in
 * `table`, chunked so a large fixture stays well under command-line and
 * SQLite statement limits. Sum the results.
 */
export function countRowsSql(
  table: "entries" | "entry_relations",
  ids: readonly string[],
  chunkSize = 100,
): string[] {
  const quote = (v: string) => `'${v.replace(/'/g, "''")}'`;
  const out: string[] = [];
  for (let i = 0; i < ids.length; i += chunkSize) {
    const chunk = ids.slice(i, i + chunkSize);
    out.push(
      `SELECT count(*) AS n FROM ${table} WHERE id IN (${chunk.map(quote).join(", ")})`,
    );
  }
  return out;
}

/**
 * Read `n` from `wrangler d1 execute --json` output:
 * `[{ "results": [{ "n": 7 }], "success": true, ... }]`.
 */
export function parseCountOutput(stdout: string): number {
  const start = stdout.indexOf("[");
  if (start < 0) throw new Error("no JSON in wrangler output");
  const parsed: unknown = JSON.parse(stdout.slice(start));
  const first = Array.isArray(parsed) ? parsed[0] : undefined;
  const row =
    isObject(first) && Array.isArray(first.results)
      ? first.results[0]
      : undefined;
  const n = isObject(row) ? Number(row.n) : NaN;
  if (!Number.isFinite(n))
    throw new Error("count missing from wrangler output");
  return n;
}
