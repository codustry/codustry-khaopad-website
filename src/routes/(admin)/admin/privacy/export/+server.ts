/**
 * GET /admin/privacy/export?email= — data-subject access request: a JSON
 * file of everything the registered handlers hold about one email.
 * Audited (by email hash).
 */
import { error } from "@sveltejs/kit";
import { logAudit } from "$lib/server/audit";
import {
  exportDataSubject,
  resolveDataSubject,
} from "$lib/server/consent/data-subject";
import { requirePrivacyAdmin } from "../guard";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform, url }) => {
  requirePrivacyAdmin(locals);
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not configured");
  const subject = await resolveDataSubject(
    env.DB,
    url.searchParams.get("email") ?? "",
  );
  if (!subject) throw error(400, "A valid email is required.");
  const data = await exportDataSubject(env.DB, subject);
  if (locals.user) {
    await logAudit(
      env.DB,
      locals.user.id,
      "privacy.export",
      subject.emailHash,
      {
        sections: Object.keys(data.sections),
      },
    );
  }
  return new Response(JSON.stringify(data, null, 2), {
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Content-Disposition": `attachment; filename="data-export-${subject.emailHash.slice(0, 12)}.json"`,
      "Cache-Control": "no-store",
    },
  });
};
