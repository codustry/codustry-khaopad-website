/**
 * Client-safe discount types and messages shared by the storefront
 * (DiscountCodeField, cart, checkout) and the server
 * (`$lib/server/shop/storefront-pricing`).
 */
import * as m from "$lib/paraglide/messages";

/** Most codes a cart can carry (pricing.ts MAX_CART_CODES). */
export const MAX_CART_CODES = 3;

export type CodeView =
  | {
      code: string;
      ok: true;
      amountSatang: number;
      freeShipping: boolean;
      gift: boolean;
    }
  | { code: string; ok: false; reason: string };

export type DiscountView = {
  id: string;
  /** The typed code; null for an automatic discount. */
  code: string | null;
  title: string | null;
  /** Per-locale titles; the storefront prefers the page locale. */
  titles: { th?: string; en?: string } | null;
  automatic: boolean;
  /** Goods part. */
  amountSatang: number;
  /** Shipping part. */
  shippingSatang: number;
  freeShipping: boolean;
  gift: boolean;
};

/**
 * A priced cart as the storefront shows it. Every amount comes from the
 * server; the page only lays it out, so the Pay button says what the
 * order charges.
 */
export type CartSummary = {
  subtotalSatang: number;
  lines: Array<{ id: string; isGift: boolean; discountSatang: number }>;
  discounts: DiscountView[];
  /** One entry per code on the cart, in the order they were added. */
  codes: CodeView[];
  goodsDiscountSatang: number;
  /** null until a shipping method is chosen. */
  shippingSatang: number | null;
  shippingDiscountSatang: number;
  codFeeSatang: number;
  /** Goods + shipping discount. */
  discountSatang: number;
  taxSatang: number;
  taxIncludedSatang: number;
  totalSatang: number;
};

/** Shopper-facing message for a discount API / validation reason code. */
export function discountErrorMessage(reason: string | undefined): string {
  switch (reason) {
    case "NOT_FOUND":
    case "MISSING_CODE":
      return m.shop_discount_err_not_found();
    // v5.1 SF-17: "not yet" only for a code that has not started; an
    // expired code says so, and a switched-off one says it is unavailable.
    case "NOT_STARTED":
      return m.shop_discount_err_not_started();
    case "EXPIRED":
    case "CODE_EXPIRED":
      return m.shop_discount_err_expired();
    case "INACTIVE":
    case "PAUSED":
    case "UNSUPPORTED":
      return m.shop_discount_err_inactive();
    case "SUBTOTAL_TOO_LOW":
      return m.shop_discount_err_subtotal();
    case "MAX_REDEMPTIONS_HIT":
    case "MAX_PER_CUSTOMER_HIT":
      return m.shop_discount_err_used_up();
    case "NOT_YOUR_CODE":
      return m.shop_discount_err_not_your_code();
    case "RATE_LIMITED":
      return m.shop_discount_err_rate_limited();
    case "NOT_COMBINABLE":
      return m.shop_discount_err_not_combinable();
    case "BETTER_DISCOUNT_APPLIED":
      return m.shop_discount_err_better_applied();
    case "CONDITIONS_NOT_MET":
      return m.shop_discount_err_conditions();
    case "GIFT_OUT_OF_STOCK":
      return m.shop_discount_err_gift_out_of_stock();
    case "SIGN_IN_REQUIRED":
      return m.shop_discount_err_sign_in();
    case "NOT_ELIGIBLE":
      return m.shop_discount_err_not_eligible();
    case "FIRST_ORDER_ONLY":
      return m.shop_discount_err_first_order();
    case "MAX_CODES":
      return m.shop_discount_err_max_codes();
    default:
      return m.shop_discount_err_generic();
  }
}

/** A discount's title in the page locale, falling back to its title. */
export function discountTitle(
  d: Pick<DiscountView, "title" | "titles">,
  locale: string,
): string | null {
  const loc = locale === "th" ? "th" : "en";
  return d.titles?.[loc] ?? d.title;
}
