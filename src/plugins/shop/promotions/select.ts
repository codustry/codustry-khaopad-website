/**
 * Selection among eligible candidates: which set of discounts applies.
 *
 * Two candidates may apply together only if each one's `combinesWith`
 * allows the other's class (mutual, as Shopify does). `combinesWith:
 * null` (every v1 row) combines with nothing, which gives the v1 rule:
 * best of one. At most one shipping discount applies.
 *
 * Every compatible subset of the (at most `MAX_POOL`) best candidates
 * is evaluated in full — stages in order, so a product discount lowers
 * the base of an order discount — and the winner is the set with the
 * largest benefit (money off plus the list value of gifts it adds).
 * Ties break, in order: more typed codes (the customer asked for that
 * code), higher Σ priority, earlier created_at, id ASC. For v1 rows this
 * is exactly discount-service's `chooseBestDiscount`.
 */
import type { AppliedDiscount, Candidate, GiftToAdd } from "./types";

/** Candidates beyond this many (by their own benefit) are not stacked. */
export const MAX_POOL = 12;

export type Outcome = {
  members: Candidate[];
  applied: AppliedDiscount[];
  gifts: GiftToAdd[];
  /** Σ amounts + list value of gifts still to add. */
  benefit: number;
};

/** Kept for callers of the best-of-one shape. */
export type Evaluated = { candidate: Candidate; applied: AppliedDiscount };

export function compatible(a: Candidate, b: Candidate): boolean {
  // A promotion never combines with itself (two of its codes).
  if (a.promotion.id === b.promotion.id) return false;
  const ca = a.promotion.combinesWith;
  const cb = b.promotion.combinesWith;
  if (!ca || !cb) return false;
  if (a.promotion.class === "shipping" && b.promotion.class === "shipping")
    return false;
  return ca[b.promotion.class] && cb[a.promotion.class];
}

const cmpStr = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

function ageKeys(o: Outcome): string[] {
  return o.members
    .map((c) => `${c.promotion.createdAt}\u0000${c.promotion.id}`)
    .sort(cmpStr);
}

export function compareOutcomes(a: Outcome, b: Outcome): number {
  const typed = (o: Outcome) =>
    o.applied.filter((x) => x.method === "code").length;
  const prio = (o: Outcome) =>
    o.members.reduce((s, c) => s + c.promotion.priority, 0);
  const byBenefit = b.benefit - a.benefit;
  if (byBenefit) return byBenefit;
  const byTyped = typed(b) - typed(a);
  if (byTyped) return byTyped;
  const byPrio = prio(b) - prio(a);
  if (byPrio) return byPrio;
  const ka = ageKeys(a);
  const kb = ageKeys(b);
  for (let i = 0; i < Math.min(ka.length, kb.length); i++) {
    const c = cmpStr(ka[i], kb[i]);
    if (c) return c;
  }
  return ka.length - kb.length;
}

/**
 * Best compatible set. `evaluate` runs the stages for a set and returns
 * null when a member gets nothing in that company (then a smaller set
 * already covers it).
 */
export function selectBestSet(
  singles: Outcome[],
  evaluate: (members: Candidate[]) => Outcome | null,
): { winner: Outcome | null; pool: Candidate[] } {
  if (singles.length === 0) return { winner: null, pool: [] };
  const sorted = [...singles].sort(compareOutcomes);
  const pool = sorted.slice(0, MAX_POOL).map((o) => o.members[0]);
  let best: Outcome = sorted[0];
  const n = pool.length;
  const ok: boolean[][] = pool.map((a) => pool.map((b) => compatible(a, b)));
  // Only sets of 2+ need evaluating; singles are already known.
  for (let mask = 1; mask < 1 << n; mask++) {
    if ((mask & (mask - 1)) === 0) continue;
    const idx: number[] = [];
    for (let i = 0; i < n; i++) if (mask & (1 << i)) idx.push(i);
    let fine = true;
    for (let x = 0; fine && x < idx.length; x++)
      for (let y = x + 1; fine && y < idx.length; y++)
        if (!ok[idx[x]][idx[y]]) fine = false;
    if (!fine) continue;
    const o = evaluate(idx.map((i) => pool[i]));
    if (o && compareOutcomes(o, best) < 0) best = o;
  }
  return { winner: best, pool };
}
