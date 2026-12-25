/**
 * Search synonyms — data access for the `search_synonyms` table
 * (migration 0050). Pure parsing/expansion lives in
 * `$lib/search/synonyms` so the admin page can preview expansions
 * client-side with exactly the storefront's logic.
 *
 * Written against the same structural `SearchDb` view as product search,
 * so it runs on `drizzle-orm/d1` in the Worker and on
 * `drizzle-orm/better-sqlite3` in tests.
 */
import { sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import type { SearchDb } from "$plugins/shop/search";
import {
  expandQuery,
  parseSynonymTerms,
  MAX_GROUPS,
} from "$lib/search/synonyms";

export type SynonymGroup = {
  id: string;
  terms: string[];
  updatedAt: string;
};

/** A rejected write, with a message safe to show the admin. */
export class SynonymInputError extends Error {
  constructor(
    message: string,
    readonly code: "too_few_terms" | "too_many_groups" | "not_found",
  ) {
    super(message);
    this.name = "SynonymInputError";
  }
}

type Row = { id: string; terms: string; updated_at: string };

function decodeTerms(raw: string): string[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.filter((t): t is string => typeof t === "string" && t !== "")
      : [];
  } catch {
    return [];
  }
}

/** Every group, oldest first (the order the admin created them in). */
export async function listSynonymGroups(db: SearchDb): Promise<SynonymGroup[]> {
  const rows = (await db.all(sql`
    SELECT id, terms, updated_at FROM search_synonyms
    ORDER BY created_at, id
  `)) as Row[];
  return rows.map((r) => ({
    id: r.id,
    terms: decodeTerms(r.terms),
    updatedAt: r.updated_at,
  }));
}

/**
 * The term lists only, for query expansion. Never throws: a missing
 * table (migration 0050 not yet applied) or a read failure means "no
 * synonyms", and search carries on unexpanded.
 */
export async function loadSynonymGroups(db: SearchDb): Promise<string[][]> {
  try {
    return (await listSynonymGroups(db))
      .map((g) => g.terms)
      .filter((t) => t.length >= 2);
  } catch {
    return [];
  }
}

/**
 * Extra phrasings for a storefront query (the original excluded), ready
 * to pass as `expansions` to `searchProducts` / `searchArticles`.
 */
export async function storefrontQueryExpansions(
  db: SearchDb,
  query: string,
): Promise<string[]> {
  const groups = await loadSynonymGroups(db);
  if (groups.length === 0) return [];
  return expandQuery(query, groups).slice(1);
}

function requireTerms(input: string): string[] {
  const terms = parseSynonymTerms(input);
  if (terms.length < 2) {
    throw new SynonymInputError(
      "A synonym group needs at least two different terms.",
      "too_few_terms",
    );
  }
  return terms;
}

export async function createSynonymGroup(
  db: SearchDb,
  input: string,
): Promise<SynonymGroup> {
  const terms = requireTerms(input);
  const [{ n }] = (await db.all(
    sql`SELECT COUNT(*) AS n FROM search_synonyms`,
  )) as { n: number }[];
  if (n >= MAX_GROUPS) {
    throw new SynonymInputError(
      `At most ${MAX_GROUPS} synonym groups can be stored.`,
      "too_many_groups",
    );
  }
  const id = nanoid();
  const now = new Date().toISOString();
  await db.run(sql`
    INSERT INTO search_synonyms (id, terms, created_at, updated_at)
    VALUES (${id}, ${JSON.stringify(terms)}, ${now}, ${now})
  `);
  return { id, terms, updatedAt: now };
}

export async function updateSynonymGroup(
  db: SearchDb,
  id: string,
  input: string,
): Promise<SynonymGroup> {
  const terms = requireTerms(input);
  const existing = (await db.all(
    sql`SELECT id FROM search_synonyms WHERE id = ${id}`,
  )) as { id: string }[];
  if (existing.length === 0) {
    throw new SynonymInputError("Synonym group not found.", "not_found");
  }
  const now = new Date().toISOString();
  await db.run(sql`
    UPDATE search_synonyms SET terms = ${JSON.stringify(terms)}, updated_at = ${now}
    WHERE id = ${id}
  `);
  return { id, terms, updatedAt: now };
}

export async function deleteSynonymGroup(
  db: SearchDb,
  id: string,
): Promise<void> {
  await db.run(sql`DELETE FROM search_synonyms WHERE id = ${id}`);
}
