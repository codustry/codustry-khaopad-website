/**
 * /admin/reports/marketing — revenue, orders and AOV by channel,
 * source, campaign or discount code (0053 order attribution).
 *
 * Admin+ only, like the finance report. Query: ?from&to (YYYY-MM-DD,
 * default this month), ?by=channel|source|campaign|discount and
 * ?model=last|first. The shop gate comes from ../+layout.server.ts.
 * Aggregation: $plugins/shop/marketing-report.ts (shared with ./csv).
 */
import { error, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import {
  buildMarketingReport,
  parseDimension,
  parseModel,
  resolveReportRange,
} from "$plugins/shop/marketing-report";
import type { PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins and super admins can access this area.");
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  const range = resolveReportRange(
    url.searchParams.get("from"),
    url.searchParams.get("to"),
  );
  const report = await buildMarketingReport(env.DB, {
    ...range,
    by: parseDimension(url.searchParams.get("by")),
    model: parseModel(url.searchParams.get("model")),
  });
  return { report };
};
