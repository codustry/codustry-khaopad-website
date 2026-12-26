/**
 * Pure helpers for R2 object keys and CDN URLs.
 *
 * Kept free of Worker/D1 imports so they are trivially unit-testable.
 * Both features are opt-in: with no prefix and no CDN base URL the
 * results are identical to the pre-existing behaviour.
 */

/** Normalise `MEDIA_KEY_PREFIX`: "" stays "", otherwise exactly one trailing "/". */
export const normalizeKeyPrefix = (prefix?: string | null): string => {
  const trimmed = (prefix ?? "").trim().replace(/^\/+/, "").replace(/\/+$/, "");
  return trimmed ? `${trimmed}/` : "";
};

/** R2 key for a NEW upload. Existing rows keep the key stored on the row. */
export const buildMediaKey = (
  prefix: string | null | undefined,
  id: string,
  filename: string,
): string => `${normalizeKeyPrefix(prefix)}media/${id}/${filename}`;

/** Normalise `MEDIA_PUBLIC_BASE_URL`: trailing slashes trimmed, empty → null. */
export const normalizeCdnBaseUrl = (url?: string | null): string | null => {
  const trimmed = (url ?? "").trim().replace(/\/+$/, "");
  return trimmed || null;
};

/** `${base}/${storedKey}` or null when no CDN base URL is configured. */
export const cdnUrlForKey = (
  baseUrl: string | null | undefined,
  r2Key: string,
): string | null => {
  const base = normalizeCdnBaseUrl(baseUrl);
  return base ? `${base}/${r2Key.replace(/^\/+/, "")}` : null;
};
