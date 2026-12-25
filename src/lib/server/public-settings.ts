/**
 * The site settings the public layout may send to the browser.
 *
 * `(www)/+layout.server.ts` used to return the whole `site_settings`
 * map, so every public page's serialized data (and the edge-cached
 * HTML) carried operator-only values such as `newsletter.resendKey`,
 * the shop notification address and merchant tax details. Only the keys
 * public components actually read are passed through.
 *
 * Adding a key: when a public component starts reading
 * `data.siteSettings.<key>`, add it here (the node test fails until you
 * do). Never add a credential; server-side loaders that need other
 * settings call `locals.content.getSettings()` themselves.
 */
import type { SiteSettings } from "$lib/server/content/types";

/** Keys rendered by the public layout, its error page and SEO defaults. */
export const PUBLIC_SETTING_KEYS = [
  "siteName",
  "defaultLocale",
  "supportedLocales",
  "cfaToken",
  "themePrimaryColor",
  "themeBackgroundColor",
  "themeForegroundColor",
  "themeAccentColor",
  "themeRadius",
  "themeFontDisplay",
  "themeLogoMediaId",
  // PDPA consent v2: the banner re-asks when this changes. Public by
  // nature (it is the version of the published policy).
  "consentPolicyVersion",
  // Marketing pixel ids (public by nature: they are in every page that
  // loads the tag). Server-side API tokens are Worker secrets, never here.
  "pixelGa4Id",
  "pixelMetaId",
  "pixelTiktokId",
  "pixelLineTagId",
] as const;

export type PublicSettingKey = (typeof PUBLIC_SETTING_KEYS)[number];
export type PublicSiteSettings = Partial<Pick<SiteSettings, PublicSettingKey>>;

function isPlainValue(v: unknown): boolean {
  if (typeof v === "string") return true;
  return Array.isArray(v) && v.every((x) => typeof x === "string");
}

/** Pick the public keys (strings / string arrays only); null stays null. */
export function publicSiteSettings(
  settings: SiteSettings | null | undefined,
): PublicSiteSettings | null {
  if (!settings) return null;
  const src = settings as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of PUBLIC_SETTING_KEYS) {
    if (!Object.hasOwn(src, key)) continue;
    const v = src[key];
    if (isPlainValue(v)) out[key] = v;
  }
  return out as PublicSiteSettings;
}
