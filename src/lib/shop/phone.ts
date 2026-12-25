/**
 * Phone numbers as E.164 (`+66812345678`), the one form stored and
 * compared everywhere (discount code binding, per-customer caps).
 *
 * Accepts what Thai shoppers type: `081-234-5678`, `0812345678`,
 * `+66 81 234 5678`, `66812345678`, `0066812345678`. A leading national
 * `0` is replaced with the default country code (Thailand). Returns null
 * when the input can't be a phone number.
 */
const COUNTRY_CODES: Record<string, string> = { TH: "66" };

export function normalizePhone(
  input: string | null | undefined,
  defaultCountry = "TH",
): string | null {
  if (!input) return null;
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Only digits and the usual separators; anything else is not a phone.
  if (!/^\+?[\d\s\-().]+$/.test(trimmed)) return null;
  let digits = trimmed.replace(/[\s\-().]/g, "");
  const cc = COUNTRY_CODES[defaultCountry] ?? "66";
  if (digits.startsWith("+")) {
    digits = digits.slice(1);
  } else if (digits.startsWith("00")) {
    digits = digits.slice(2);
  } else if (digits.startsWith("0")) {
    digits = cc + digits.slice(1);
  } else if (!(digits.startsWith(cc) && digits.length >= cc.length + 8)) {
    // A bare national number without its trunk 0 (e.g. 812345678).
    digits = cc + digits;
  }
  if (!/^[1-9]\d{6,14}$/.test(digits)) return null;
  // Thai numbers: 8 digits after the country code (fixed line) or 9
  // (mobile). Anything else under +66 is a typo.
  if (digits.startsWith("66") && !/^66\d{8,9}$/.test(digits)) return null;
  return "+" + digits;
}
