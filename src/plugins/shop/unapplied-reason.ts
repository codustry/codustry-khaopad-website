/**
 * Why money was recorded as unapplied, stored as a CODE on the ledger
 * row's `note` and turned into words only when shown (Paraglide), so the
 * Thai admin reads Thai. Pure; shared by the server and the admin UI.
 *
 * Format: `ux:<code>;<key>=<value>;…` (values are short tokens: integer
 * satang or a status word). Rows written before codes existed hold
 * English text; `parseUnappliedNote` returns null for them and the UI
 * shows the text as is.
 */

export const UNAPPLIED_CODES = [
  /** The captured amount is not the order total. */
  "amount_mismatch",
  /** Paid after the order was cancelled / refunded. */
  "not_payable",
  /** A second payment on an already-paid order. */
  "second_payment",
  /** Staff booked a transfer slip on an order that no longer took money. */
  "slip_not_payable",
] as const;
export type UnappliedCode = (typeof UNAPPLIED_CODES)[number];

const PREFIX = "ux:";
const TOKEN = /^[A-Za-z0-9_.-]{1,40}$/;

export function unappliedNote(
  code: UnappliedCode,
  params: Record<string, string | number> = {},
): string {
  const parts = Object.entries(params)
    .filter(([k, v]) => TOKEN.test(k) && TOKEN.test(String(v)))
    .map(([k, v]) => `${k}=${v}`);
  return [`${PREFIX}${code}`, ...parts].join(";");
}

export function parseUnappliedNote(
  note: string | null | undefined,
): { code: UnappliedCode; params: Record<string, string> } | null {
  if (!note || !note.startsWith(PREFIX)) return null;
  const [head, ...rest] = note.slice(PREFIX.length).split(";");
  if (!(UNAPPLIED_CODES as readonly string[]).includes(head)) return null;
  const params: Record<string, string> = {};
  for (const part of rest) {
    const at = part.indexOf("=");
    if (at > 0) params[part.slice(0, at)] = part.slice(at + 1);
  }
  return { code: head as UnappliedCode, params };
}
