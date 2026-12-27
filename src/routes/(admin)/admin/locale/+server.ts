import { error } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import {
  isAdminLocale,
  saveAdminLocalePreference,
  setAdminLocaleCookie,
} from "$lib/server/i18n/admin-locale";
import type { RequestHandler } from "./$types";

/**
 * POST /admin/locale  `{ "locale": "th" }`
 *
 * Called by the header language menu (AdminLocaleToggle). Sets the
 * KP_ADMIN_LOCALE cookie (path /admin) and saves the choice as the
 * signed-in user's preference, so it follows them to other devices.
 *
 * JSON only: a cross-site page cannot send `application/json` without a
 * CORS preflight, which this endpoint never answers. The admin write
 * guard in hooks.server.ts already requires a staff session for any
 * non-GET /admin/* request; the role check here is the action's own.
 */
export const POST: RequestHandler = async ({
  request,
  locals,
  platform,
  cookies,
}) => {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!hasRole(locals.user, "author")) throw error(403, "Forbidden");
  if (!request.headers.get("content-type")?.includes("application/json")) {
    throw error(415, "Expected application/json");
  }

  let locale: unknown;
  try {
    locale = ((await request.json()) as { locale?: unknown })?.locale;
  } catch {
    throw error(400, "Invalid JSON");
  }
  if (!isAdminLocale(locale)) throw error(400, "Unsupported locale");

  setAdminLocaleCookie(cookies, locale);
  if (platform?.env?.DB) {
    await saveAdminLocalePreference(platform.env.DB, locals.user.id, locale);
  }
  return new Response(null, { status: 204 });
};
