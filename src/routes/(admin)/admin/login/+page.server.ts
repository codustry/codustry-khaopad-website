import { redirect } from "@sveltejs/kit";
import { hasAnySuperAdmin } from "$lib/server/auth/bootstrap";
import { safeAdminNext } from "$lib/admin-next";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  const next = safeAdminNext(url.searchParams.get("next"));
  // If already logged in, redirect to dashboard (or where they were going)
  if (locals.user) {
    throw redirect(302, next ?? "/admin/dashboard");
  }

  const bootstrapNeeded =
    locals.platformReady && platform?.env
      ? !(await hasAnySuperAdmin(platform.env.DB))
      : false;

  return { bootstrapNeeded, next };
};
