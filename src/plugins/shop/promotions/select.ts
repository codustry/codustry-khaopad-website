/**
 * Selection among eligible candidates.
 *
 * Two candidates may apply together only if each one's `combinesWith`
 * allows the other's class (mutual). `combinesWith: null` (every v1 row)
 * combines with nothing, which gives today's rule: best of one.
 *
 * The winner is the set with the largest total benefit. Ties break, in
 * order: more typed codes (the customer asked for that code), higher Σ
 * priority, earlier created_at, id ASC. For v1 rows this is exactly
 * discount-service's `chooseBestDiscount` over
 * `evaluateAutomaticDiscounts`.
 */
import type { AppliedDiscount, Candidate } from "./types";

export type Evaluated = { candidate: Candidate; applied: AppliedDiscount };

export function compatible(a: Candidate, b: Candidate): boolean {
  const ca = a.promotion.combinesWith;
  const cb = b.promotion.combinesWith;
  if (!ca || !cb) return false;
  return ca[b.promotion.class] && cb[a.promotion.class];
}

function compareCandidates(a: Evaluated, b: Evaluated): number {
  return (
    b.applied.amountSatang - a.applied.amountSatang ||
    (b.applied.method === "code" ? 1 : 0) -
      (a.applied.method === "code" ? 1 : 0) ||
    b.candidate.promotion.priority - a.candidate.promotion.priority ||
    (a.candidate.promotion.createdAt < b.candidate.promotion.createdAt
      ? -1
      : a.candidate.promotion.createdAt > b.candidate.promotion.createdAt
        ? 1
        : 0) ||
    (a.candidate.promotion.id < b.candidate.promotion.id
      ? -1
      : a.candidate.promotion.id > b.candidate.promotion.id
        ? 1
        : 0)
  );
}

/**
 * Best of one: the single most valuable candidate. (Stacking compatible
 * candidates arrives with combinations; until then a set never has more
 * than one member, which is also all a v1 row can ever be part of.)
 */
export function selectBest(evaluated: Evaluated[]): {
  winner: Evaluated | null;
  losers: Evaluated[];
} {
  if (evaluated.length === 0) return { winner: null, losers: [] };
  const sorted = [...evaluated].sort(compareCandidates);
  return { winner: sorted[0], losers: sorted.slice(1) };
}
