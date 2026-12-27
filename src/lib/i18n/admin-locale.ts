/**
 * Admin UI locale: resolution order, cookie, and the "admin-complete"
 * locale set.
 *
 * The admin has its own locale, independent of the storefront. The
 * public site keys its locale on the URL (`/en/…`, `/th/…`) and
 * Paraglide's `PARAGLIDE_LOCALE` cookie; the admin used to read that
 * same cookie, so opening the storefront's `/en/` switched the admin to
 * English. The admin now reads only its own cookie, scoped to `/admin`.
 *
 * Pure module: no Node, no SvelteKit imports, so the server hook, the
 * client strategy and the tests share one implementation.
 */

/** The admin's locale cookie. Path `/admin`, so the storefront never sees it. */
export const ADMIN_LOCALE_COOKIE = "KP_ADMIN_LOCALE";
export const ADMIN_LOCALE_COOKIE_PATH = "/admin";
/** One year, like Paraglide's own locale cookie. */
export const ADMIN_LOCALE_COOKIE_MAX_AGE = 60 * 60 * 24 * 365;

/** Paraglide custom strategy that reads {@link ADMIN_LOCALE_COOKIE} on the client. */
export const ADMIN_COOKIE_STRATEGY = "custom-adminCookie" as const;

/** Fallback when `ADMIN_DEFAULT_LOCALE` is unset. */
export const ADMIN_DEFAULT_LOCALE_FALLBACK = "th";

/**
 * A locale is offered in the admin only when at least this share of the
 * admin's message keys has a translation.
 */
export const ADMIN_LOCALE_THRESHOLD = 0.98;

/** Language names in their own language, so each reads to the people who need it. */
export const LOCALE_ENDONYMS: Record<string, string> = {
  en: "English",
  th: "ไทย",
  zh: "中文",
  ja: "日本語",
  ko: "한국어",
  vi: "Tiếng Việt",
  lo: "ລາວ",
  km: "ខ្មែរ",
  my: "မြန်မာ",
  ms: "Bahasa Melayu",
  id: "Bahasa Indonesia",
  fr: "Français",
  de: "Deutsch",
  es: "Español",
};

export function localeEndonym(locale: string): string {
  return LOCALE_ENDONYMS[locale] ?? locale.toUpperCase();
}

declare const __KP_ADMIN_LOCALES__: string[] | undefined;

/**
 * Locales whose admin catalogue is at least {@link ADMIN_LOCALE_THRESHOLD}
 * translated. Computed at build time from `messages/*.json` by
 * `admin-locale-coverage.ts` (wired through `define` in vite.config.ts).
 * `null` outside a Vite build (unit tests): callers then fall back to
 * every compiled locale.
 */
export const BUILD_ADMIN_LOCALES: readonly string[] | null =
  typeof __KP_ADMIN_LOCALES__ !== "undefined" &&
  Array.isArray(__KP_ADMIN_LOCALES__)
    ? __KP_ADMIN_LOCALES__
    : null;

/** Admin-complete locales among the compiled ones, in compiled order. */
export function adminLocalesFrom(
  compiled: readonly string[],
  complete: readonly string[] | null = BUILD_ADMIN_LOCALES,
): string[] {
  if (!complete) return [...compiled];
  const list = compiled.filter((l) => complete.includes(l));
  return list.length > 0 ? list : [...compiled];
}

// ─── Coverage ────────────────────────────────────────────

/**
 * Message keys a source file calls: `m.key(` and `m["key"]`.
 * The admin key set is the union over `src/routes/(admin)` and
 * `src/lib/components/admin`.
 */
export function extractMessageKeys(source: string): Set<string> {
  const keys = new Set<string>();
  for (const match of source.matchAll(/\bm\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
    keys.add(match[1]);
  }
  for (const match of source.matchAll(
    /\bm\[\s*["']([A-Za-z_][A-Za-z0-9_]*)["']\s*\]/g,
  )) {
    keys.add(match[1]);
  }
  return keys;
}

export type Catalog = Record<string, unknown>;

/**
 * Share (0–1) of `keys` that `catalog` translates with a non-empty
 * string. Keys the base catalogue does not define are not real messages
 * and are ignored.
 */
export function catalogCoverage(
  keys: Iterable<string>,
  catalog: Catalog,
  base: Catalog,
): number {
  let total = 0;
  let translated = 0;
  for (const key of keys) {
    if (typeof base[key] !== "string") continue;
    total++;
    const value = catalog[key];
    if (typeof value === "string" && value.trim() !== "") translated++;
  }
  return total === 0 ? 1 : translated / total;
}

/** Locales (in the given order) whose admin coverage meets the threshold. */
export function completeAdminLocales(
  keys: Iterable<string>,
  catalogs: Record<string, Catalog>,
  baseLocale: string,
  threshold: number = ADMIN_LOCALE_THRESHOLD,
): string[] {
  const keyList = [...keys];
  const base = catalogs[baseLocale] ?? {};
  return Object.keys(catalogs).filter(
    (locale) =>
      locale === baseLocale ||
      catalogCoverage(keyList, catalogs[locale], base) >= threshold,
  );
}

// ─── Resolution ──────────────────────────────────────────

/**
 * Accept-Language entries, best first: `th-TH,th;q=0.9,en;q=0.8` →
 * `["th-th", "th", "en"]`. Wildcards and q=0 entries are dropped.
 */
export function parseAcceptLanguage(
  header: string | null | undefined,
): string[] {
  if (!header) return [];
  return header
    .split(",")
    .map((part, index) => {
      const [tag, ...params] = part.trim().split(";");
      let q = 1;
      for (const p of params) {
        const [k, v] = p.trim().split("=");
        if (k === "q") {
          const n = Number(v);
          q = Number.isFinite(n) ? n : 0;
        }
      }
      return { tag: tag.trim().toLowerCase(), q, index };
    })
    .filter((e) => e.tag && e.tag !== "*" && e.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((e) => e.tag);
}

/** Best available locale for an Accept-Language header, or null. */
export function matchAcceptLanguage(
  header: string | null | undefined,
  available: readonly string[],
): string | null {
  for (const tag of parseAcceptLanguage(header)) {
    const exact = available.find((l) => l.toLowerCase() === tag);
    if (exact) return exact;
    const primary = tag.split("-")[0];
    const byPrimary = available.find(
      (l) => l.toLowerCase().split("-")[0] === primary,
    );
    if (byPrimary) return byPrimary;
  }
  return null;
}

export interface AdminLocaleInputs {
  /** `users.admin_locale` of the signed-in user. */
  userLocale?: string | null;
  /** The {@link ADMIN_LOCALE_COOKIE} value. Never the storefront cookie. */
  cookieLocale?: string | null;
  acceptLanguage?: string | null;
  /** `ADMIN_DEFAULT_LOCALE` env var; unset means `th`. */
  adminDefaultLocale?: string | null;
  /** `DEFAULT_LOCALE` env var. */
  defaultLocale?: string | null;
  /** Admin-complete locales; every candidate is checked against this. */
  available: readonly string[];
}

/**
 * The admin locale, in order: the user's saved preference, the admin
 * cookie, the browser's Accept-Language, `ADMIN_DEFAULT_LOCALE` (default
 * `th`), then `DEFAULT_LOCALE`. Each step is skipped unless its value is
 * an admin-complete locale.
 */
export function resolveAdminLocale(inputs: AdminLocaleInputs): string {
  const { available } = inputs;
  const ok = (v: string | null | undefined): v is string =>
    !!v && available.includes(v);
  if (ok(inputs.userLocale)) return inputs.userLocale;
  if (ok(inputs.cookieLocale)) return inputs.cookieLocale;
  const negotiated = matchAcceptLanguage(inputs.acceptLanguage, available);
  if (negotiated) return negotiated;
  const adminDefault =
    inputs.adminDefaultLocale?.trim() || ADMIN_DEFAULT_LOCALE_FALLBACK;
  if (ok(adminDefault)) return adminDefault;
  if (ok(inputs.defaultLocale)) return inputs.defaultLocale;
  return available[0] ?? "en";
}

/** Reads one cookie from a `document.cookie`-style string. */
export function readCookie(cookieString: string, name: string): string | null {
  for (const part of cookieString.split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim());
      } catch {
        return null;
      }
    }
  }
  return null;
}
