/**
 * /admin/settings/seo — Search & AI discovery settings.
 *
 * - robots.txt: which AI crawlers to block (with presets) and extra lines
 *   appended to the generated file (validated line by line).
 * - /agents.md and /llms.txt: the generated document, previewed here,
 *   and an optional hand-written replacement.
 *
 * Admins and super admins, like the main settings page.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { canManageSettings } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { resolveOrigin } from "$lib/seo";
import {
  AI_CRAWLERS,
  ROBOTS_BLOCKED_BOTS_KEY,
  ROBOTS_CUSTOM_KEY,
  buildRobotsTxt,
  normalizeBlockedBots,
  validateCustomRobots,
} from "$lib/server/seo/robots";
import {
  AGENTS_MD_OVERRIDE_KEY,
  MAX_AGENTS_MD_LENGTH,
  normalizeAgentsOverride,
} from "$lib/server/seo/agents-md";
import { generateAgentsMd } from "$lib/server/seo/agents-data";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins and super admins can manage site settings.");
  }
  const settings = await locals.content.getSettings();
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const blockedBots = normalizeBlockedBots(settings[ROBOTS_BLOCKED_BOTS_KEY]);
  const rawCustom = settings[ROBOTS_CUSTOM_KEY];
  const custom = typeof rawCustom === "string" ? rawCustom : "";
  return {
    crawlers: AI_CRAWLERS,
    blockedBots,
    custom,
    agentsOverride:
      normalizeAgentsOverride(settings[AGENTS_MD_OVERRIDE_KEY]) ?? "",
    generatedAgentsMd: await generateAgentsMd({ locals, platform, origin }),
    // What production serves with the saved settings.
    robotsPreview: buildRobotsTxt({
      workersEnv: "production",
      origin,
      blockedBots,
      custom,
    }),
    isProduction:
      (platform?.env as { WORKERS_ENV?: string } | undefined)?.WORKERS_ENV ===
      "production",
    maxAgentsLength: MAX_AGENTS_MD_LENGTH,
  };
};

export const actions: Actions = {
  default: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!canManageSettings(locals.user)) {
      return fail(403, { error: "forbidden" as const });
    }
    const fd = await request.formData();
    const blockedBots = normalizeBlockedBots(fd.getAll("blocked_bot"));
    const custom = validateCustomRobots(String(fd.get("robots_custom") ?? ""));
    if (!custom.ok) {
      return fail(400, { error: custom.error, line: custom.line ?? null });
    }
    const agentsRaw = String(fd.get("agents_md") ?? "");
    if (agentsRaw.trim().length > MAX_AGENTS_MD_LENGTH) {
      return fail(400, { error: "agents_too_long" as const, line: null });
    }
    const agentsOverride = normalizeAgentsOverride(agentsRaw);

    await locals.content.updateSettings({
      // undefined deletes the row: "nothing blocked" is the default.
      [ROBOTS_BLOCKED_BOTS_KEY]: blockedBots.length ? blockedBots : undefined,
      [ROBOTS_CUSTOM_KEY]: custom.value || undefined,
      [AGENTS_MD_OVERRIDE_KEY]: agentsOverride ?? undefined,
    });
    if (platform?.env?.DB) {
      await logAudit(
        platform.env.DB,
        locals.user.id,
        "settings.update",
        "seo",
        {
          blockedBots,
          customRobots: Boolean(custom.value),
          agentsOverride: Boolean(agentsOverride),
        },
      );
    }
    return { ok: true };
  },
};
