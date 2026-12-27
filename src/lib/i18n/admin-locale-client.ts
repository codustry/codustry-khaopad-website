/**
 * Client half of the admin locale: the `custom-adminCookie` Paraglide
 * strategy that `/admin/*` routes resolve with (see route-strategies.ts).
 *
 * Importing this module registers the strategy. The admin layout imports
 * it, so it is in place before the admin hydrates.
 *
 * getLocale: the `KP_ADMIN_LOCALE` cookie when it names an admin locale,
 * otherwise the `<html lang>` the server rendered (which already applied
 * the user's preference, Accept-Language and ADMIN_DEFAULT_LOCALE).
 *
 * setLocale is deliberately a no-op. Paraglide calls it on first
 * `getLocale()` with whatever it resolved; writing the cookie there
 * would pin a negotiated locale on the first visit. Only an explicit
 * choice (the header menu, Admin → Profile) writes the cookie.
 */
import { defineCustomClientStrategy, locales } from "$lib/paraglide/runtime";
import {
  ADMIN_COOKIE_STRATEGY,
  ADMIN_LOCALE_COOKIE,
  ADMIN_LOCALE_COOKIE_MAX_AGE,
  ADMIN_LOCALE_COOKIE_PATH,
  adminLocalesFrom,
  readCookie,
} from "./admin-locale";

/** Locales the admin language menu offers. */
export const ADMIN_LOCALES = adminLocalesFrom(locales);

defineCustomClientStrategy(ADMIN_COOKIE_STRATEGY, {
  getLocale: () => {
    if (typeof document === "undefined") return undefined;
    const fromCookie = readCookie(document.cookie, ADMIN_LOCALE_COOKIE);
    if (fromCookie && ADMIN_LOCALES.includes(fromCookie)) return fromCookie;
    const lang = document.documentElement.lang;
    return lang && (locales as readonly string[]).includes(lang)
      ? lang
      : undefined;
  },
  setLocale: () => {},
});

/** Writes the admin cookie (path /admin) from the browser. */
export function writeAdminLocaleCookie(locale: string): void {
  if (typeof document === "undefined") return;
  const secure = location.protocol === "https:" ? "; Secure" : "";
  document.cookie = `${ADMIN_LOCALE_COOKIE}=${encodeURIComponent(locale)}; path=${ADMIN_LOCALE_COOKIE_PATH}; max-age=${ADMIN_LOCALE_COOKIE_MAX_AGE}; SameSite=Lax${secure}`;
}
