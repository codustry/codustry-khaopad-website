/**
 * Promotions v2 engine (pure). See engine.ts.
 */
export { evaluatePromotions, lineDiscountsOf } from "./engine";
export { normalizeV1, type V1DiscountRow } from "./normalize";
export { gateCandidate, goodsSubtotal } from "./eligibility";
export { compatible, compareOutcomes, selectBestSet, MAX_POOL } from "./select";
export { lineMatches, percentOf } from "./targets";
export {
  loadCandidates,
  loadLineFacts,
  paidOrderCount,
  MAX_CART_CODES,
  type CodeProblem,
  type LoadedCandidates,
} from "./load";
export type * from "./types";
