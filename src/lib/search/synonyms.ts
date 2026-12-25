/**
 * Search synonyms — pure helpers shared by the admin editor (client-side
 * preview) and the storefront search loaders.
 *
 * A synonym *group* is a list of interchangeable terms, e.g.
 * `["น้ำหอม", "perfume", "fragrance"]`. Every term in a group expands to
 * every other one (two-way). Groups live in the `search_synonyms` table
 * (migration 0050) and are edited at /admin/settings/search.
 *
 * Expansion is substring-based so it works for Thai, which has no
 * spaces between words: the query "น้ำหอมกุหลาบ" contains the term
 * "น้ำหอม", so "perfumeกุหลาบ" and "fragranceกุหลาบ" are searched as
 * well (see `expandQuery`). Latin terms only match on word boundaries,
 * so a "tee" ↔ "t-shirt" group does not rewrite "teepee".
 */

/** Most terms kept in one group. */
export const MAX_TERMS_PER_GROUP = 20;
/** Longest single term, in characters. */
export const MAX_TERM_LENGTH = 64;
/** Most groups the admin may store. */
export const MAX_GROUPS = 500;
/**
 * Most phrasings one query fans out to (the original included). Each
 * becomes an `OR` branch of the FTS MATCH, so this bounds query cost.
 */
export const MAX_EXPANSIONS = 8;

/** Normalise one term: NFC, trimmed, inner whitespace collapsed. */
export function normalizeTerm(term: string): string {
  return term.normalize("NFC").replace(/\s+/g, " ").trim();
}

/**
 * Parse admin input into a clean group. Terms are separated by commas
 * (ASCII or Thai-keyboard full-width), semicolons or new lines.
 * Duplicates (case-insensitive) and empty entries are dropped; terms
 * are capped at {@link MAX_TERM_LENGTH} characters and the group at
 * {@link MAX_TERMS_PER_GROUP} terms.
 */
export function parseSynonymTerms(input: string): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input.split(/[,;\n\r，、]+/)) {
    const term = [...normalizeTerm(raw)].slice(0, MAX_TERM_LENGTH).join("");
    if (!term) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(term);
    if (out.length >= MAX_TERMS_PER_GROUP) break;
  }
  return out;
}

const LATIN_WORD = /[\p{Script=Latin}\p{Nd}]/u;

/**
 * Find `term` in `query` (both already lower-cased). Latin-script edges
 * must sit on a word boundary; Thai (and other scripts without spaces)
 * match anywhere. Returns the index, or -1.
 */
function findTerm(query: string, term: string): number {
  const needsStart = LATIN_WORD.test(term[0] ?? "");
  const needsEnd = LATIN_WORD.test(term[term.length - 1] ?? "");
  let from = 0;
  while (from <= query.length - term.length) {
    const at = query.indexOf(term, from);
    if (at === -1) return -1;
    const before = query[at - 1] ?? "";
    const after = query[at + term.length] ?? "";
    const startOk = !needsStart || !LATIN_WORD.test(before);
    const endOk = !needsEnd || !LATIN_WORD.test(after);
    if (startOk && endOk) return at;
    from = at + 1;
  }
  return -1;
}

/**
 * Expand a search query with synonym groups.
 *
 * Returns the phrasings to search for, the original query first. For
 * every group with a term found in the query, each other term of that
 * group produces one variant in which the matched term is replaced
 * (longest term wins when several overlap, so "eau de parfum" beats
 * "parfum"). Variants are not chained: expansion is one level deep.
 * Matching is case-insensitive; the result is de-duplicated
 * case-insensitively and capped at {@link MAX_EXPANSIONS}.
 */
export function expandQuery(
  query: string,
  groups: readonly (readonly string[])[],
): string[] {
  const original = normalizeTerm(query);
  if (!original) return [];
  const lower = original.toLowerCase();
  const out = [original];
  const seen = new Set([lower]);
  const push = (v: string) => {
    const n = normalizeTerm(v);
    const key = n.toLowerCase();
    if (!n || seen.has(key) || out.length >= MAX_EXPANSIONS) return;
    seen.add(key);
    out.push(n);
  };

  for (const group of groups) {
    const terms = group.map(normalizeTerm).filter(Boolean);
    // Longest first: the most specific term in the group claims the
    // match. Variants are then emitted in the admin's own order.
    const byLength = [...terms].sort((a, b) => b.length - a.length);
    for (const term of byLength) {
      const at = findTerm(lower, term.toLowerCase());
      if (at === -1) continue;
      for (const other of terms) {
        if (other.toLowerCase() === term.toLowerCase()) continue;
        push(original.slice(0, at) + other + original.slice(at + term.length));
      }
      break;
    }
    if (out.length >= MAX_EXPANSIONS) break;
  }
  return out;
}
