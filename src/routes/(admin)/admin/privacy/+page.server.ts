/**
 * /admin/privacy — PDPA consent v2.
 *
 * - Consent records: the server-side consent log, filterable, with a
 *   CSV export (./consent.csv).
 * - Consent settings: the policy version (changing it re-prompts every
 *   visitor) and the retention window for superseded records.
 * - Data-subject requests: export (./export?email=) or erase what the
 *   site holds about one email address, through the handler registry in
 *   $lib/server/consent/data-subject.
 */
import { error, fail } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { count } from "drizzle-orm";
import { logAudit } from "$lib/server/audit";
import {
  consentEvents,
  consentSettings,
  listConsentEvents,
  MAX_CONSENT_RETENTION_DAYS,
  MIN_CONSENT_RETENTION_DAYS,
} from "$lib/server/consent";
import {
  eraseDataSubject,
  resolveDataSubject,
} from "$lib/server/consent/data-subject";
import { filterFromUrl, requirePrivacyAdmin } from "./guard";
import type { Actions, PageServerLoad } from "./$types";

const PAGE_SIZE = 50;

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  requirePrivacyAdmin(locals);
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not configured");

  const page = Math.max(1, Number(url.searchParams.get("page") ?? "1") || 1);
  const filter = filterFromUrl(url);
  const [rows, settings, totalRow] = await Promise.all([
    listConsentEvents(env.DB, filter, {
      limit: PAGE_SIZE,
      offset: (page - 1) * PAGE_SIZE,
    }),
    locals.content.getSettings().catch(() => null),
    drizzle(env.DB).select({ n: count() }).from(consentEvents).get(),
  ]);
  // Exact filtered totals would need a second filtered COUNT; the page
  // links only need to know whether another page exists.
  const filtered = Object.values(filter).some(Boolean);
  const total = filtered
    ? (page - 1) * PAGE_SIZE + rows.length + (rows.length === PAGE_SIZE ? 1 : 0)
    : (totalRow?.n ?? rows.length);

  return {
    rows,
    page,
    pageSize: PAGE_SIZE,
    total,
    settings: consentSettings(settings),
    limits: {
      min: MIN_CONSENT_RETENTION_DAYS,
      max: MAX_CONSENT_RETENTION_DAYS,
    },
  };
};

export const actions: Actions = {
  settings: async ({ request, locals, platform }) => {
    requirePrivacyAdmin(locals);
    const fd = await request.formData();
    const version = String(fd.get("policy_version") ?? "").trim();
    const days = Number(fd.get("retention_days"));
    if (!/^[A-Za-z0-9._-]{1,32}$/.test(version)) {
      return fail(400, { settingsError: "version" as const });
    }
    if (
      !Number.isInteger(days) ||
      days < MIN_CONSENT_RETENTION_DAYS ||
      days > MAX_CONSENT_RETENTION_DAYS
    ) {
      return fail(400, { settingsError: "retention" as const });
    }
    const before = consentSettings(
      await locals.content.getSettings().catch(() => null),
    );
    await locals.content.updateSettings({
      consentPolicyVersion: version,
      consentRetentionDays: days,
    });
    if (platform?.env?.DB && locals.user) {
      await logAudit(
        platform.env.DB,
        locals.user.id,
        "settings.update",
        "privacy",
        {
          consentPolicyVersion: { from: before.policyVersion, to: version },
          consentRetentionDays: { from: before.retentionDays, to: days },
        },
      );
    }
    return { settingsSaved: true };
  },

  erase: async ({ request, locals, platform }) => {
    requirePrivacyAdmin(locals);
    const env = platform?.env;
    if (!env?.DB) return fail(503, { dsrError: "platform" as const });
    const fd = await request.formData();
    const subject = await resolveDataSubject(
      env.DB,
      String(fd.get("email") ?? ""),
    );
    if (!subject) return fail(400, { dsrError: "email" as const });
    const { results, errors } = await eraseDataSubject(env.DB, subject);
    const erased = Object.values(results).reduce((n, r) => n + r.erased, 0);
    const retained = Object.entries(results)
      .filter(([, r]) => r.retained)
      .map(([id, r]) => ({ id, note: r.retained as string }));
    if (locals.user) {
      // The audit row names the request by email hash, not the address.
      await logAudit(
        env.DB,
        locals.user.id,
        "privacy.erase",
        subject.emailHash,
        {
          erased,
          sections: Object.keys(results),
          errors,
        },
      );
    }
    return { dsrErased: { erased, retained, errors: Object.keys(errors) } };
  },
};
