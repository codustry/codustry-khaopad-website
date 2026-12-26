/**
 * /admin/settings/pixels — consent-gated marketing pixels.
 *
 * IDs only (GA4 measurement id, Meta Pixel id, TikTok Pixel code, LINE
 * Tag id); they are public by nature. Server-side API tokens are Worker
 * secrets (docs/DEPLOYMENT.md); this page reports set / not set only,
 * plus the latest server-side conversion deliveries.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { canManageSettings } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import {
  pixelConfigFromSettings,
  validPixelId,
  type PixelDestination,
} from "$lib/marketing/pixels";
import type { Actions, PageServerLoad } from "./$types";

function guard(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins and super admins can manage site settings.");
  }
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  guard(locals);
  const env = platform?.env;
  const settings = await locals.content.getSettings().catch(() => null);
  const config = pixelConfigFromSettings(settings);
  let recent: Array<{
    id: string;
    eventId: string;
    status: string;
    attempts: number;
    lastError: string | null;
    updatedAt: string;
    results: Record<string, { ok: boolean; status?: number }>;
  }> = [];
  if (env?.DB) {
    const res = await env.DB.prepare(
      `SELECT id, event_id, status, attempts, last_error, updated_at, results_json
         FROM conversion_outbox ORDER BY updated_at DESC LIMIT 20`,
    )
      .all<Record<string, unknown>>()
      .catch(() => ({ results: [] as Record<string, unknown>[] }));
    recent = (res.results ?? []).map((r) => {
      let results = {};
      try {
        results = JSON.parse(String(r.results_json ?? "{}"));
      } catch {
        /* keep empty */
      }
      return {
        id: String(r.id),
        eventId: String(r.event_id),
        status: String(r.status),
        attempts: Number(r.attempts),
        lastError: (r.last_error as string | null) ?? null,
        updatedAt: String(r.updated_at),
        results,
      };
    });
  }
  return {
    ids: {
      ga4: config.ga4 ?? "",
      meta: config.meta ?? "",
      tiktok: config.tiktok ?? "",
      line: config.line ?? "",
    },
    secrets: {
      ga4: !!env?.GA4_API_SECRET,
      meta: !!env?.META_CAPI_TOKEN,
      tiktok: !!env?.TIKTOK_EVENTS_TOKEN,
    },
    recent,
  };
};

const FIELDS: Array<[PixelDestination, string, string]> = [
  ["ga4", "ga4", "pixelGa4Id"],
  ["meta", "meta", "pixelMetaId"],
  ["tiktok", "tiktok", "pixelTiktokId"],
  ["line", "line", "pixelLineTagId"],
];

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    guard(locals);
    const fd = await request.formData();
    const update: Record<string, string | undefined> = {};
    for (const [dest, field, key] of FIELDS) {
      const raw = String(fd.get(field) ?? "").trim();
      if (!raw) {
        update[key] = undefined;
        continue;
      }
      const v = validPixelId(dest, raw);
      if (!v) return fail(400, { invalid: dest });
      // Stored JSON-quoted: settings are JSON-parsed on read, and a bare
      // 16-digit Meta id would come back as a lossy number.
      update[key] = JSON.stringify(v);
    }
    await locals.content.updateSettings(update);
    if (platform?.env?.DB && locals.user) {
      await logAudit(
        platform.env.DB,
        locals.user.id,
        "settings.update",
        "pixels",
        {
          configured: Object.entries(update)
            .filter(([, v]) => v)
            .map(([k]) => k),
        },
      );
    }
    return { saved: true };
  },
};
