/**
 * Promotions v2 engine (pure). See engine.ts.
 */
export { evaluatePromotions, lineDiscountsOf } from "./engine";
export { normalizeV1, type V1DiscountRow } from "./normalize";
export { gateCandidate, goodsSubtotal } from "./eligibility";
export { compatible, selectBest } from "./select";
export type * from "./types";
