/**
 * Pragmatic email-address check shared by every public endpoint that
 * accepts one (forms, comments, newsletter, reviews, back-in-stock) and
 * by the content registry's `email` field type.
 *
 * Deliberately not RFC 5322. It rejects what a real mailbox never
 * contains but a spoofing or spam payload does: whitespace, control
 * characters, invisible format characters (zero-width space / joiner,
 * BOM, soft hyphen, bidi embeddings, overrides and isolates) and
 * combining marks that are not attached to a non-ASCII letter. Those let `admin@example.com` and a lookalike with an
 * invisible character compare unequal while displaying identically in
 * the CMS, and bidi controls can reorder how an address is shown.
 *
 * Internationalised addresses (non-ASCII letters, including scripts
 * such as Thai that are written with combining marks) are accepted.
 */

/** RFC 5321 path limit. */
export const MAX_EMAIL_LENGTH = 254;

const SHAPE_RE = /^[^@]+@[^@.]+(?:\.[^@.]+)+$/;
// \p{C}: control, format (Cf covers ZWSP/ZWJ/BOM/bidi), unassigned,
// private use. \p{Z}: every space and separator.
const FORBIDDEN_RE = /[\p{C}\p{Z}]/u;
// A combining mark is only legitimate on a non-ASCII letter (Thai vowel
// and tone marks, Devanagari matras, …). On an ASCII character, at the
// start, or after punctuation it only serves to make one address look
// like another (`a` + U+0301 renders as `á`).
const STRAY_MARK_RE = /(?:^|\p{ASCII}|[^\p{L}\p{M}])\p{M}/u;

export function isValidEmail(value: string): boolean {
  if (typeof value !== "string") return false;
  if (value.length === 0 || value.length > MAX_EMAIL_LENGTH) return false;
  if (FORBIDDEN_RE.test(value) || STRAY_MARK_RE.test(value)) return false;
  return SHAPE_RE.test(value);
}
