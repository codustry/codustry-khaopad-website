import { error, redirect } from "@sveltejs/kit";
import { canManageSettings } from "$lib/server/auth/permissions";

/**
 * /admin/privacy and its endpoints: admins and super admins only (the
 * same gate as site settings). Endpoints don't run layout loads, so each
 * file calls this itself.
 */
export function requirePrivacyAdmin(locals: App.Locals): void {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) {
    throw error(
      403,
      "Only admins and super admins can manage privacy records.",
    );
  }
}

export function filterFromUrl(url: URL) {
  return {
    source: url.searchParams.get("source"),
    action: url.searchParams.get("action"),
    subject: url.searchParams.get("q"),
    from: url.searchParams.get("from"),
    to: url.searchParams.get("to"),
  };
}
