/**
 * Client-safe discount helpers shared by the storefront field and the
 * server loaders (`$lib/server/shop/discount-link`).
 */
import * as m from "$lib/paraglide/messages";

export type AppliedDiscount =
  | { code: string; ok: true; amountSatang: number; freeShipping: boolean }
  | { code: string; ok: false; reason: string };

/**
 * An automatic discount that beats the cart's code (or applies with no
 * code). Its sentinel code is never shown: it can't be typed or removed.
 */
export type AutomaticDiscount = { amountSatang: number; freeShipping: boolean };

/** Shopper-facing message for a discount API / validation reason code. */
export function discountErrorMessage(reason: string | undefined): string {
  switch (reason) {
    case "NOT_FOUND":
    case "MISSING_CODE":
      return m.shop_discount_err_not_found();
    case "INACTIVE":
    case "NOT_STARTED":
    case "EXPIRED":
    case "CODE_EXPIRED":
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
    default:
      return m.shop_discount_err_generic();
  }
}
