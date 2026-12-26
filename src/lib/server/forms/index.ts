/**
 * Helpers for form submission validation + rate limiting (v2.0a).
 */
import { isValidEmail } from "$lib/email";
import type { FormField, FormRecord } from "$lib/server/content/types";
import {
  HONEYPOT_FIELD,
  RATE_LIMIT_MAX_PER_WINDOW,
  RATE_LIMIT_WINDOW_SECONDS,
} from "$lib/forms/constants";

// Re-exported for compatibility with existing server-side imports.
// The constants themselves live in `$lib/forms/constants` so client
// components (e.g. v2.0c CommentSection) can use the honeypot name
// without pulling a server-only module into the client bundle.
export { HONEYPOT_FIELD, RATE_LIMIT_MAX_PER_WINDOW, RATE_LIMIT_WINDOW_SECONDS };

/** HKDF `info` label for the IP-hash key; bump the version to rotate. */
const IP_HASH_INFO = "khaopad:ip-hash:v1";

const ipHashKeys = new Map<string, Promise<CryptoKey>>();

/** HMAC-SHA256 key derived from the app secret with HKDF (cached). */
function ipHashKey(secret: string): Promise<CryptoKey> {
  let key = ipHashKeys.get(secret);
  if (!key) {
    key = (async () => {
      const base = await crypto.subtle.importKey(
        "raw",
        new TextEncoder().encode(secret),
        "HKDF",
        false,
        ["deriveKey"],
      );
      return crypto.subtle.deriveKey(
        {
          name: "HKDF",
          hash: "SHA-256",
          salt: new Uint8Array(0),
          info: new TextEncoder().encode(IP_HASH_INFO),
        },
        base,
        { name: "HMAC", hash: "SHA-256", length: 256 },
        false,
        ["sign"],
      );
    })();
    ipHashKeys.set(secret, key);
  }
  return key;
}

function hex16(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 16);
}

/**
 * Hash an IP address to 16 hex chars. We never store the raw IP — only
 * the hash, used as a coarse cluster key for rate limiting + spam
 * detection.
 *
 * Pass `secret` (`env.BETTER_AUTH_SECRET`): the hash is then
 * HMAC-SHA256 under a key derived from it with HKDF. A plain SHA-256 of
 * an IPv4 address is reversible by trying all 2^32 addresses, so a
 * leaked table of unsalted hashes was a table of IPs. Without a secret
 * (unit tests, a misconfigured install) it falls back to plain SHA-256
 * so callers keep working. The output format is unchanged; hashes
 * written before this change simply stop matching, which only resets
 * the short rate-limit windows.
 */
export async function hashIp(ip: string, secret?: string): Promise<string> {
  const data = new TextEncoder().encode(ip);
  if (secret) {
    const key = await ipHashKey(secret);
    return hex16(await crypto.subtle.sign("HMAC", key, data));
  }
  return hex16(await crypto.subtle.digest("SHA-256", data));
}

/**
 * Hash the requester's IP for a public endpoint, or undefined when the
 * address is unknown (`getClientAddress` throws in some dev servers).
 */
export async function requestIpHash(
  getClientAddress: () => string,
  secret: string | undefined,
): Promise<string | undefined> {
  let ip: string;
  try {
    ip = getClientAddress();
  } catch {
    return undefined;
  }
  return ip ? hashIp(ip, secret) : undefined;
}

/**
 * Validate the submitted payload against the form's field definitions.
 * Returns the cleaned data (only known fields, trimmed strings) or an
 * error message describing the first failure.
 */
export function validateSubmission(
  form: FormRecord,
  payload: Record<string, FormDataEntryValue>,
): { ok: true; data: Record<string, string> } | { ok: false; error: string } {
  // Honeypot. A real visitor's browser leaves the hidden input empty;
  // most spam bots fill every input. Reject (silently 200) when set.
  const hp = payload[HONEYPOT_FIELD];
  if (typeof hp === "string" && hp.trim() !== "") {
    return { ok: false, error: "Honeypot tripped." };
  }

  const data: Record<string, string> = {};
  for (const field of form.fields) {
    const raw = payload[field.name];
    const value = typeof raw === "string" ? raw.trim() : "";

    if (field.kind === "checkbox") {
      // Browsers omit unchecked checkboxes from form data; treat that
      // as "off". Required-checkbox is the GDPR consent pattern.
      const checked = value !== "" && value !== "off";
      if (field.required && !checked) {
        return {
          ok: false,
          error: `Field "${field.label}" is required.`,
        };
      }
      data[field.name] = checked ? "on" : "";
      continue;
    }

    if (field.required && !value) {
      return { ok: false, error: `Field "${field.label}" is required.` };
    }

    if (field.kind === "email" && value) {
      // Pragmatic check (no full RFC parser): shape, plus no invisible,
      // bidi, control or combining characters. See $lib/email.
      if (!isValidEmail(value)) {
        return { ok: false, error: `"${field.label}" is not a valid email.` };
      }
    }

    const max =
      "maxLength" in field && typeof field.maxLength === "number"
        ? field.maxLength
        : 5000;
    if (value.length > max) {
      return {
        ok: false,
        error: `"${field.label}" exceeds maximum length of ${max} chars.`,
      };
    }

    data[field.name] = value;
  }

  return { ok: true, data };
}

/**
 * The first problem in a field list, or null when it is valid. `index`
 * points at the field (0-based) so the editor can mark it; -1 means the
 * value is not a list of fields at all.
 */
export type FieldListProblem = {
  index: number;
  problem: "shape" | "name" | "label" | "kind";
};

export function fieldListProblem(value: unknown): FieldListProblem | null {
  if (!Array.isArray(value)) return { index: -1, problem: "shape" };
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== "object") return { index, problem: "shape" };
    const { name, label, kind } = item as FormField;
    if (typeof name !== "string" || !name.trim())
      return { index, problem: "name" };
    // A field without a label shows up blank on the site and in the
    // submissions view, so the builder requires one.
    if (typeof label !== "string" || !label.trim())
      return { index, problem: "label" };
    if (!["text", "email", "textarea", "checkbox"].includes(kind))
      return { index, problem: "kind" };
  }
  return null;
}

/** Stable JSON re-serialization for FormField[]. */
export function isValidFieldList(value: unknown): value is FormField[] {
  return fieldListProblem(value) === null;
}

const DEFAULT_SUCCESS: Record<"en" | "th", string> = {
  en: "Thanks — we'll be in touch.",
  th: "ขอบคุณ เราจะติดต่อกลับโดยเร็ว",
};

/**
 * The thank-you message for a submission, in the visitor's language.
 * Falls back to the other language's message when only one is set, and
 * to a built-in line when neither is.
 */
export function successMessageFor(
  messages: { en?: string; th?: string },
  locale: string | null | undefined,
): string {
  const lang: "en" | "th" = locale === "th" ? "th" : "en";
  const other = lang === "th" ? "en" : "th";
  return messages[lang] || messages[other] || DEFAULT_SUCCESS[lang];
}

/**
 * The visitor's language for a public form post: an explicit `locale`
 * field, else the first path segment of the page that posted it
 * (`/th/contact`), else the request locale.
 */
export function submissionLocale(
  payload: Record<string, FormDataEntryValue>,
  referer: string | null,
  fallback: string,
): string {
  const explicit = payload.locale;
  if (explicit === "th" || explicit === "en") return explicit;
  if (referer) {
    try {
      const seg = new URL(referer).pathname.split("/")[1];
      if (seg === "th" || seg === "en") return seg;
    } catch {
      // not a URL
    }
  }
  return fallback;
}
