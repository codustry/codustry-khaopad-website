/**
 * URL checks for values that end up in an `href` / `src` attribute.
 *
 * Svelte escapes attribute values but does not neutralise a
 * `javascript:` (or `data:`, `vbscript:` …) URL, so anything
 * user-authored that becomes a link has to be checked against a scheme
 * allowlist first. Shared by the markdown sanitiser and the navigation
 * renderer; pure, so it is safe to import on server and client.
 */

/**
 * Whether `value` is relative or uses one of `schemes` (lower-case, no
 * colon). Runs on the value with ASCII control characters and whitespace
 * removed, because browsers ignore those when reading a scheme
 * (`java\tscript:` is `javascript:`). Entity decoding is the caller's
 * job (the sanitiser decodes attribute values before calling this).
 */
export function isSafeUrl(
  value: string,
  schemes: readonly string[] = ["http", "https", "mailto"],
): boolean {
  // eslint-disable-next-line no-control-regex
  const compact = value.replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  if (compact === "") return false;
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(compact);
  if (!scheme) return true; // relative: /path, #frag, ?q, page
  return schemes.includes(scheme[1].toLowerCase());
}

/** Schemes a navigation item may link to. */
const NAV_SCHEMES = new Set(["http:", "https:", "mailto:", "tel:"]);

/**
 * Normalise a custom navigation URL, or return `null` when it is not
 * allowed. Accepted: a site-relative path (`/about`, not `//host`), a
 * fragment or query (`#team`, `?q=x`), or an absolute `http:`,
 * `https:`, `mailto:` or `tel:` URL. Everything else — `javascript:`,
 * `data:`, protocol-relative `//host`, bare words — is refused.
 *
 * Used when an item is saved AND when it is rendered, so rows stored
 * before the check existed cannot emit a dangerous `href`.
 */
export function safeNavUrl(raw: string | null | undefined): string | null {
  const value = (raw ?? "").trim();
  if (!value) return null;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\s]/.test(value)) return null;
  if (value.startsWith("#") || value.startsWith("?")) return value;
  if (value.startsWith("/")) {
    // `//host` and `/\host` are protocol-relative in browsers.
    return value[1] === "/" || value[1] === "\\" ? null : value;
  }
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  if (!NAV_SCHEMES.has(parsed.protocol)) return null;
  if (
    (parsed.protocol === "http:" || parsed.protocol === "https:") &&
    !parsed.hostname
  ) {
    return null;
  }
  return value;
}
