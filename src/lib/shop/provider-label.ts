/**
 * The name an admin sees for a payment provider id ("cod", "beam",
 * "promptpay_direct", "tonbab_pos"…). Raw ids are for logs; a Thai
 * owner should read "เก็บเงินปลายทาง", not "cod".
 */
import * as m from "$lib/paraglide/messages";

type Locale = "en" | "th";

const LABELS: Record<string, (locale?: Locale) => string> = {
  beam: () => "Beam",
  stripe: () => "Stripe",
  tonbab: () => "Tonbab",
  tonbab_pos: () => "Tonbab POS",
  manual: (locale) => m.shop_pay_kind_manual({}, locale ? { locale } : {}),
  promptpay_direct: (locale) =>
    m.shop_method_promptpay_direct({}, locale ? { locale } : {}),
  external: (locale) => m.shop_pay_kind_external({}, locale ? { locale } : {}),
  cod: (locale) => m.shop_method_cod({}, locale ? { locale } : {}),
};

/** `locale` defaults to the current (admin) locale. */
export function providerLabel(
  id: string | null | undefined,
  locale?: Locale,
): string {
  if (!id) return "—";
  return LABELS[id]?.(locale) ?? id;
}
