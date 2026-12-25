import { error, redirect } from "@sveltejs/kit";
import { canManageSettings } from "$lib/server/auth/permissions";
import {
  connectorHealth,
  getActiveConnectorByKind,
  listConnectorManifests,
  localized,
} from "$lib/server/connectors";
import { getLocale } from "$lib/paraglide/runtime";
import type { PageServerLoad } from "./$types";

/**
 * /admin/settings/apps — Apps & channels: one card per connector
 * manifest with its install status, last activity and 24-hour errors.
 * Admin+ (canManageSettings).
 */
export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) throw error(403, "Admins only");
  const d1 = platform?.env?.DB;
  const locale = getLocale();
  const cards = await Promise.all(
    listConnectorManifests().map(async (m) => {
      const install = d1 ? await getActiveConnectorByKind(d1, m.id) : null;
      const health = d1
        ? await connectorHealth(d1, { id: install?.id ?? "", kind: m.id })
        : { errors24h: 0, lastActivityAt: null, queued: 0 };
      return {
        kind: m.id,
        name: localized(m.name, locale),
        description: localized(m.description, locale),
        capabilities: [...m.capabilities],
        status: install?.status ?? "not_connected",
        lastActivityAt: install?.lastRunAt ?? health.lastActivityAt,
        errors24h: health.errors24h,
      };
    }),
  );
  return { cards };
};
