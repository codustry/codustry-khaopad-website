import { error, redirect } from "@sveltejs/kit";
import { hasRole } from "./permissions";

/**
 * Staff gate for admin loads and form actions: redirect to the login page
 * when signed out, 403 when signed in below `author` (a storefront
 * customer). Returns the user, narrowed to non-null.
 *
 * Actions need this even though the admin layout already gates staff:
 * SvelteKit runs a form action without running any load, so the layout
 * guard never sees a POST. `hooks.server.ts` also refuses non-GET admin
 * requests from non-staff as a backstop; this keeps each route correct
 * on its own.
 */
export function requireAuthor(
  locals: App.Locals,
): NonNullable<App.Locals["user"]> {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "author")) {
    throw error(403, "This area is for staff accounts.");
  }
  return locals.user;
}
