/**
 * Up to two initials for an avatar.
 *
 * Thai writes some vowels before the consonant they follow in speech
 * (เ แ โ ใ ไ), and tone marks and above/below vowels are combining
 * characters. Taking the first character of "เจ้าของ" gave "เ"; the
 * initial is the first consonant, "จ". Combining marks are skipped for
 * every script.
 */
const LEADING_THAI_VOWELS = /[เ-ไ]/;
const COMBINING = /\p{M}/u;

function initialOf(word: string): string {
  for (const ch of word) {
    if (LEADING_THAI_VOWELS.test(ch) || COMBINING.test(ch)) continue;
    return ch.toUpperCase();
  }
  return "";
}

export function initials(name: string): string {
  return name.trim().split(/\s+/).slice(0, 2).map(initialOf).join("") || "?";
}
