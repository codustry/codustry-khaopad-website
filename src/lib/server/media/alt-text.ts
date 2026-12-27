/**
 * The alt text to store after the media details sheet is saved, or
 * `undefined` when it is unchanged and nothing should be written.
 *
 * The form trims what it posts, so the stored value is compared trimmed
 * too: an untouched sheet never rewrites a stored alt text (its
 * surrounding spaces included), and an empty field clears it to null.
 */
export function altTextUpdate(
  posted: string,
  stored: string | null | undefined,
): string | null | undefined {
  const next = posted.trim();
  if (next === (stored ?? "").trim()) return undefined;
  return next || null;
}
