/**
 * /admin/kit — the admin kit catalogue: every kit component and state,
 * with Thai and English sample copy, at desktop width or in a 375px phone
 * frame. A design reference for engine and plugin developers, not a
 * screen shop staff need: super_admin only in production, anyone signed
 * in under `vite dev`. Everyone else gets a plain 404, so the route does
 * not advertise itself.
 */
import { dev } from "$app/environment";
import { error, redirect } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!dev && locals.user.role !== "super_admin") throw error(404, "Not found");
  const sample = url.searchParams.get("sample") === "en" ? "en" : "th";
  const view = url.searchParams.get("view") === "phone" ? "phone" : "desktop";
  return {
    sample,
    view,
    framed: url.searchParams.get("frame") === "1",
  } as const;
};
