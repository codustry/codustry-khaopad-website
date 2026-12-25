/**
 * GET /admin/redirects/export — every redirect as CSV (from,to,status).
 * The same columns the import accepts, so an export round-trips.
 */
import { error, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { allRedirects, redirectsToCsv } from "$lib/server/seo/redirects";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can export redirects.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const rows = await allRedirects(drizzle(env.DB));
  const day = new Date().toISOString().slice(0, 10);
  return new Response(redirectsToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="redirects-${day}.csv"`,
      "Cache-Control": "no-store",
    },
  });
};
