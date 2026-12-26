/**
 * Shopper-facing messages for /api/shop/checkout/pay refusals (v5.1
 * SF-01). The endpoint's `message` is English and written for logs; the
 * storefront shows a localized message chosen by `code` instead, so an
 * operator detail (secret names, an admin path) can never reach a
 * customer even if a server message regresses.
 */
import * as m from "$lib/paraglide/messages";

export function payErrorMessage(code: string | undefined): string {
  switch (code) {
    case "PAYMENT_PROVIDER_NOT_CONFIGURED":
    case "PROMPTPAY_DIRECT_UNAVAILABLE":
      return m.shop_err_payment_method_unavailable();
    case "OUT_OF_STOCK":
    case "STOCK_CHECK_FAILED":
      return m.shop_err_item_unavailable();
    case "ORDER_NOT_PENDING":
      return m.shop_err_order_not_pending();
    default:
      return m.shop_err_payment_provider();
  }
}
