/**
 * GET /admin/reports/marketing/csv — CSV download of the marketing
 * report, same parameters as the page. Endpoints don't run layout
 * loads, so the admin and shop guards are repeated here.
 */
import { error, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { requirePluginEnabled } from "$lib/server/plugins/enabled";
import {
  buildMarketingReport,
  marketingReportToCsv,
  parseDimension,
  parseModel,
  resolveReportRange,
} from "$plugins/shop/marketing-report";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins and super admins can access this area.");
  }
  await requirePluginEnabled(locals.content, "shop");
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
  const name = `marketing-${report.by}-${report.model}-${range.from}-to-${range.to}.csv`;
  return new Response(marketingReportToCsv(report), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
};
