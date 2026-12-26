/**
 * Order timeline text in the admin's language.
 *
 * The order service writes each event's message as English text (it
 * runs in webhooks and background jobs with no request locale, and old
 * rows already hold that text). The event heading was translated but
 * the body under it was not, so a Thai owner read "Marked delivered"
 * and "Payment confirmed (THB 561.50 via cod)" on every order.
 *
 * This maps the messages the service writes back to Paraglide strings,
 * re-formatting amounts in the admin locale and naming providers.
 * Anything it does not recognise (staff notes, free text, newer
 * messages) is shown as written, so nothing is ever hidden.
 */
import * as m from "$lib/paraglide/messages";
import { formatMoney } from "$lib/i18n/format";
import { providerLabel } from "./provider-label";

type Locale = "en" | "th";

/** "THB 561.50", "฿1,234.00" → satang; null when it is not an amount. */
function satangOf(text: string): number | null {
  const digits = text.replace(/[^0-9.]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(digits)) return null;
  return Math.round(Number(digits) * 100);
}

function money(text: string, locale: Locale): string {
  const s = satangOf(text);
  return s === null ? text : formatMoney(s, locale);
}

export function orderEventText(
  message: string | null | undefined,
  locale: Locale,
): string {
  if (!message) return "";
  const o = { locale };
  let r: RegExpMatchArray | null;

  if ((r = message.match(/^Payment confirmed \((.+) via (.+)\)$/)))
    return m.shop_event_text_paid(
      { amount: money(r[1], locale), provider: providerLabel(r[2], locale) },
      o,
    );
  if ((r = message.match(/^Refunded (.+?)( \(full\))?(?: — ([\s\S]*))?$/))) {
    const amount = money(r[1], locale);
    const base = r[2]
      ? m.shop_event_text_refunded_full({ amount }, o)
      : m.shop_event_text_refunded({ amount }, o);
    return r[3] ? `${base} — ${r[3]}` : base;
  }
  if ((r = message.match(/^Shipped via (.+)$/)))
    return m.shop_event_text_shipped_via({ detail: r[1] }, o);
  if (message === "Marked fulfilled") return m.shop_event_text_fulfilled({}, o);
  if (message === "Marked delivered") return m.shop_event_text_delivered({}, o);
  if ((r = message.match(/^Order (\S+) created \((.+)\)$/)))
    return m.shop_event_text_created(
      { number: r[1], amount: money(r[2], locale) },
      o,
    );
  if (message === "Order cancelled (payment failed or abandoned)")
    return m.shop_event_text_cancelled_unpaid({}, o);
  if ((r = message.match(/^Customer requested a return(?: — ([\s\S]*))?$/)))
    return r[1]
      ? `${m.shop_event_text_return_requested({}, o)} — ${r[1]}`
      : m.shop_event_text_return_requested({}, o);
  const RETURNS: Record<string, () => string> = {
    "Return approved": () => m.shop_event_text_return_approved({}, o),
    "Return received": () => m.shop_event_text_return_received({}, o),
    "Return refunded": () => m.shop_event_text_return_refunded({}, o),
    "Return rejected": () => m.shop_event_text_return_rejected({}, o),
  };
  return RETURNS[message]?.() ?? message;
}
