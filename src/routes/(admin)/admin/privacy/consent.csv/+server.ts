/**
 * GET /admin/privacy/consent.csv — the consent log as CSV, with the same
 * filters as the page (source, action, q = email or id, from, to).
 */
import { error } from "@sveltejs/kit";
import {
  CONSENT_CSV_MAX_ROWS,
  consentEventsToCsv,
  listConsentEvents,
} from "$lib/server/consent";
import { filterFromUrl, requirePrivacyAdmin } from "../guard";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform, url }) => {
  requirePrivacyAdmin(locals);
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not configured");
  const rows = await listConsentEvents(env.DB, filterFromUrl(url), {
    limit: CONSENT_CSV_MAX_ROWS,
  });
  const stamp = new Date().toISOString().slice(0, 10);
  return new Response(consentEventsToCsv(rows), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="consent-records-${stamp}.csv"`,
      "Cache-Control": "no-store",
    },
  });
};
