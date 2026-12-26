/**
 * Promotions v2 engine: types.
 *
 * The engine is pure: no I/O, no clock, no randomness. Everything it
 * needs (candidates, their usage counts, the customer, `now`) comes in
 * through `EngineInput`, and the same input always gives the same
 * result. Loading candidates and counts, and the atomic reservation,
 * stay in discount-service.ts.
 *
 * Money is integer satang. Times are ISO-8601 UTC strings.
 */

export type PromotionType =
  | "amount_off_products"
  | "amount_off_order"
  | "buy_x_get_y"
  | "gift_with_purchase"
  | "free_gift"
  | "free_shipping"
  | "spend_tiers";

export type DiscountClass = "product" | "order" | "shipping";

export type PromotionValue = {
  kind: "percent" | "fixed";
  /** Percent off, may be fractional (10.5). */
  percent: number | null;
  fixedSatang: number | null;
  /** Cap on a percent discount; null = none. */
  maxDiscountSatang: number | null;
  /** Fixed only: per item (true) or split across the entitled items. */
  appliesOnEachItem?: boolean;
};

/**
 * Which lines a promotion targets, already resolved by the loader
 * (collection slugs → ids, product SKUs → product ids). Variant SKUs are
 * matched on the line's own SKU, the contract's join key. Gift lines
 * never match.
 */
export type TargetSet = {
  scope: "all" | "products" | "variants" | "collections";
  productIds: string[];
  variantIds: string[];
  variantSkus: string[];
  collectionIds: string[];
  excludeVariantIds: string[];
  excludeVariantSkus: string[];
  /** Skip lines already at a sale price. */
  excludeOnSale: boolean;
};

export type PromotionTier = {
  minSubtotalSatang: number | null;
  minQuantity: number | null;
  value: PromotionValue;
};

export type PromotionConditions = {
  minQuantity: number | null;
  /** BXGY / GWP prerequisite. */
  buys: {
    items: TargetSet;
    quantity: number | null;
    amountSatang: number | null;
  } | null;
  /** spend_tiers, ascending. */
  tiers: PromotionTier[] | null;
};

export type BxgyReward = {
  items: TargetSet;
  quantity: number;
  percent: number;
};

export type GiftReward = {
  /** null when the gift SKU isn't sold here (the promotion can't apply). */
  variantId: string | null;
  quantity: number;
  /** The gift variant's current price: the line's list price. */
  unitPriceSatang: number;
  /** Enough stock to add the gift (loader checks available ≥ quantity). */
  inStock: boolean;
  whenOutOfStock: "skip" | "block";
};

export type PromotionEligibility = {
  customers: "all" | "listed" | "segment";
  /** Lower-case. */
  emails: string[];
  /** E.164. */
  phones: string[];
  segment: string | null;
  signedInOnly: boolean;
};

export type ShippingRule = {
  maxShippingSatang: number | null;
  countries: string[];
  postcodes: string[];
};

export type CombinesWith = {
  product: boolean;
  order: boolean;
  shipping: boolean;
};

/** A redeem code matched for a typed code (0052). */
export type RedeemCodeRef = {
  id: string;
  code: string;
  status: "active" | "disabled";
  maxUses: number | null;
  expiresAt: string | null;
  /** Binding; the caller passes E.164 phones and lower-case emails. */
  customerId: string | null;
  customerEmail: string | null;
  customerPhone: string | null;
};

/** One promotion in the engine's normalised shape (v1 and v2 rows alike). */
export type PromotionV2 = {
  id: string;
  /** 1 = a v1 row, normalised; 2 = native v2. */
  engineVersion: 1 | 2;
  type: PromotionType;
  class: DiscountClass;
  method: "code" | "automatic";
  /** The promotion row's own code (a sentinel for automatics). */
  code: string;
  value: PromotionValue | null;
  minSubtotalSatang: number | null;
  startsAt: string | null;
  endsAt: string | null;
  active: boolean;
  maxRedemptions: number | null;
  maxPerCustomer: number | null;
  /** null = combines with nothing (v1 behaviour: best of one). */
  combinesWith: CombinesWith | null;
  priority: number;
  createdAt: string;
  // ── v2 only (absent or null on a normalised v1 row) ─────────
  title?: string | null;
  /** Shopper-facing titles per locale (`title_localizations`). */
  titles?: { th?: string; en?: string };
  /** Emergency local pause of a connector-managed promotion. */
  pausedLocally?: boolean;
  targets?: TargetSet | null;
  conditions?: PromotionConditions | null;
  bxgy?: BxgyReward | null;
  gift?: GiftReward | null;
  eligibility?: PromotionEligibility | null;
  shipping?: ShippingRule | null;
  usesPerOrderLimit?: number | null;
  /** local | global (global = reserved across channels too). */
  redemptionScope?: "local" | "global";
};

/** Usage counts preloaded by the caller (reserved + redeemed). */
export type CandidateUsage = {
  /** Uses of the promotion. */
  total: number;
  /** Uses by this customer; null when there is no identity to key on. */
  perCustomer: number | null;
  /** Uses of the matched redeem code; null when there is none. */
  perCode: number | null;
};

export type Candidate = {
  promotion: PromotionV2;
  /** Set for a typed code: the redeem code the customer typed. */
  redeemCode?: RedeemCodeRef | null;
  usage: CandidateUsage;
};

export type EngineLine = {
  id: string;
  variantId: string;
  productId: string;
  sku: string | null;
  collectionIds: string[];
  /** Already the sold price (sale prices applied upstream). */
  unitPriceSatang: number;
  quantity: number;
  onSale: boolean;
  isGift: boolean;
  giftDiscountId?: string;
};

export type EngineCustomer = {
  userId?: string | null;
  /** Lower-case. */
  email?: string | null;
  /** E.164. */
  phone?: string | null;
  /** Paid orders so far; null = unknown yet. */
  paidOrderCount: number | null;
};

export type EngineInput = {
  lines: EngineLine[];
  shipping: { satang: number; country: string; postcode?: string } | null;
  customer: EngineCustomer;
  candidates: Candidate[];
  now: string;
  /** Gift promotions the buyer removed from this cart: never re-added. */
  declinedGifts?: string[];
};

export type DiscountRejectReason =
  // Same reasons as discount-service (v1).
  | "INACTIVE"
  | "NOT_STARTED"
  | "EXPIRED"
  | "MAX_REDEMPTIONS_HIT"
  | "MAX_PER_CUSTOMER_HIT"
  | "SUBTOTAL_TOO_LOW"
  // Promotions v2.
  | "NOT_FOUND"
  | "CODE_EXPIRED"
  | "NOT_YOUR_CODE"
  | "NOT_COMBINABLE"
  | "BETTER_DISCOUNT_APPLIED"
  | "UNSUPPORTED"
  /** Eligibility list, segment or sign-in rule not met. */
  | "NOT_ELIGIBLE"
  | "FIRST_ORDER_ONLY"
  /** The buyer must be signed in. */
  | "SIGN_IN_REQUIRED"
  /** Nothing in the cart qualifies (targets, buys, minimum quantity). */
  | "CONDITIONS_NOT_MET"
  | "GIFT_OUT_OF_STOCK"
  /** Paused here (local pause) or not active. */
  | "PAUSED";

export type LineAllocation = { lineId: string; satang: number };

export type AppliedDiscount = {
  discountId: string;
  redeemCodeId?: string;
  /** The typed code, or the promotion's own code for an automatic. */
  code: string;
  method: "code" | "automatic";
  type: PromotionType;
  class: DiscountClass;
  /** Goods part + shipping part. */
  amountSatang: number;
  /** Goods part, per line, in input line order (zeros included). */
  lineAllocations: LineAllocation[];
  /** Part paid against shipping. */
  shippingSatang: number;
};

export type RejectedDiscount = {
  discountId: string;
  code?: string;
  reason: DiscountRejectReason;
};

export type GiftToAdd = {
  discountId: string;
  variantId: string;
  quantity: number;
  unitPriceSatang: number;
};

export type EngineResult = {
  /** In application order: product → order → shipping. */
  applied: AppliedDiscount[];
  /** Gifts whose promotion applies but whose line isn't in the cart yet. */
  giftsToAdd: GiftToAdd[];
  /** Ids of gift lines whose promotion no longer applies. */
  giftsToRemove: string[];
  rejected: RejectedDiscount[];
  /** Σ applied amounts (goods + shipping). */
  discountSatang: number;
  shippingDiscountSatang: number;
};
