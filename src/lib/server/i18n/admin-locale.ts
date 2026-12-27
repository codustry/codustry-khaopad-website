import type { Cookies } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import * as schema from "$lib/server/content/schema";
import { locales } from "$lib/paraglide/runtime.js";
import {
  ADMIN_LOCALE_COOKIE,
  ADMIN_LOCALE_COOKIE_MAX_AGE,
  ADMIN_LOCALE_COOKIE_PATH,
  adminLocalesFrom,
} from "$lib/i18n/admin-locale";

/** Locales the admin may use: compiled AND at least 98% translated. */
export const SERVER_ADMIN_LOCALES: readonly string[] =
  adminLocalesFrom(locales);

export function isAdminLocale(value: unknown): value is string {
  return typeof value === "string" && SERVER_ADMIN_LOCALES.includes(value);
}

/**
 * Sets the admin locale cookie. Scoped to `/admin` so the storefront
 * never reads or overwrites it, and readable by script because the
 * client-side Paraglide strategy resolves from it.
 */
export function setAdminLocaleCookie(cookies: Cookies, locale: string): void {
  cookies.set(ADMIN_LOCALE_COOKIE, locale, {
    path: ADMIN_LOCALE_COOKIE_PATH,
    maxAge: ADMIN_LOCALE_COOKIE_MAX_AGE,
    sameSite: "lax",
    httpOnly: false,
  });
}

export function clearAdminLocaleCookie(cookies: Cookies): void {
  cookies.delete(ADMIN_LOCALE_COOKIE, { path: ADMIN_LOCALE_COOKIE_PATH });
}

/**
 * Saves (or, with `null`, clears) a user's admin language preference.
 * The caller validates the locale with {@link isAdminLocale}.
 */
export async function saveAdminLocalePreference(
  d1: D1Database,
  userId: string,
  locale: string | null,
): Promise<void> {
  const db = drizzle(d1, { schema });
  await db
    .update(schema.users)
    .set({ adminLocale: locale, updatedAt: new Date().toISOString() })
    .where(eq(schema.users.id, userId));
}
