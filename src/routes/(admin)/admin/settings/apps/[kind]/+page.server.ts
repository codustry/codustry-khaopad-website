import { error, fail, redirect } from "@sveltejs/kit";
import { logAudit } from "$lib/server/audit";
import {
  loadProductSyncSettings,
  saveProductSyncSettings,
} from "$lib/server/connectors/product-sync/engine";
import { canManageSettings, hasRole } from "$lib/server/auth/permissions";
import {
  ConnectorError,
  connectorHealth,
  disconnectConnector,
  enqueueJob,
  getActiveConnectorByKind,
  getConnectorManifest,
  listJobs,
  localized,
  setCapabilities,
  setPaused,
} from "$lib/server/connectors";
import {
  grantTonbabDiscountAccess,
  TONBAB_DISCOUNT_SCOPES,
} from "$lib/server/connectors/tonbab";
import { getLocale } from "$lib/paraglide/runtime";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

/**
 * /admin/settings/apps/[kind] — one connector: status, capabilities,
 * Sync now, pause/resume, disconnect, and a summary of problems.
 * Admins view and run it; only a super admin can disconnect.
 */
export const load: PageServerLoad = async ({ locals, platform, params }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) throw error(403, "Admins only");
  const manifest = getConnectorManifest(params.kind);
  if (!manifest) throw error(404, "Unknown connector");
  const d1 = platform?.env?.DB;
  const locale = getLocale();
  const install = d1 ? await getActiveConnectorByKind(d1, manifest.id) : null;
  const health = d1
    ? await connectorHealth(d1, { id: install?.id ?? "", kind: manifest.id })
    : { errors24h: 0, lastActivityAt: null, queued: 0 };
  const problems =
    d1 && install
      ? await listJobs(d1, install.id, {
          statuses: ["failed", "dead"],
          limit: 5,
        })
      : [];
  return {
    manifest: {
      kind: manifest.id,
      name: localized(manifest.name, locale),
      description: localized(manifest.description, locale),
      capabilities: [...manifest.capabilities],
      auth: manifest.auth,
      canSyncNow: Boolean(manifest.syncNowJob),
      setupHref: manifest.setupHref ?? null,
      config: (manifest.config ?? []).map((f) => ({
        key: f.key,
        label: localized(f.label, locale),
      })),
    },
    install: install && {
      id: install.id,
      status: install.status,
      capabilities: install.capabilities,
      config: install.config,
      lastRunAt: install.lastRunAt,
      lastInboundAt: install.lastInboundAt,
      lastOutboundAt: install.lastOutboundAt,
      lastError: install.lastError,
      lastErrorAt: install.lastErrorAt,
      createdAt: install.createdAt,
    },
    health,
    problems: problems.map((j) => ({
      id: j.id,
      kind: j.kind,
      status: j.status,
      lastError: j.lastError,
      updatedAt: j.updatedAt,
    })),
    // Product sync settings (Tonbab only): who owns price and titles.
    productSync:
      manifest.id === "tonbab" && d1 ? await loadProductSyncSettings(d1) : null,
    // Promotions v2: whether the connector's key can push promotions and
    // codes. Granting it later is a super admin action (grantDiscounts).
    discountAccess:
      manifest.id === "tonbab" && d1 && install?.apiKeyId
        ? await tonbabDiscountAccess(d1, install.apiKeyId)
        : null,
    canGrantDiscounts: hasRole(locals.user, "super_admin"),
    canDisconnect: hasRole(locals.user, "super_admin"),
    canPair:
      Boolean(manifest.createPairing) && hasRole(locals.user, "super_admin"),
  };
};

async function loadInstall(
  locals: App.Locals,
  platform: App.Platform | undefined,
  kind: string,
) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) throw error(403, "Admins only");
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not ready");
  const install = await getActiveConnectorByKind(env.DB, kind);
  if (!install) throw error(404, "Not connected");
  return { env, install, user: locals.user };
}

async function tonbabDiscountAccess(
  d1: D1Database,
  apiKeyId: string,
): Promise<{ granted: boolean }> {
  const row = await d1
    .prepare(`SELECT scopes FROM api_keys WHERE id = ?1`)
    .bind(apiKeyId)
    .first<{ scopes: string }>();
  let scopes: string[] = [];
  try {
    scopes = JSON.parse(row?.scopes ?? "[]");
  } catch {
    /* none */
  }
  return {
    granted: TONBAB_DISCOUNT_SCOPES.every((s) => scopes.includes(s)),
  };
}

export const actions: Actions = {
  /**
   * Promotions v2: give an existing Tonbab pairing the discount scopes
   * (super admin). Same key, audited; Tonbab is told to re-read health.
   */
  grantDiscounts: async ({ locals, platform, params }) => {
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    if (!hasRole(user, "super_admin"))
      return fail(403, { error: m.admin_err_super_admin_only() });
    if (install.kind !== "tonbab")
      return fail(400, { error: m.admin_apps_err_discounts_tonbab_only() });
    try {
      await grantTonbabDiscountAccess(
        { env, content: locals.content },
        install.id,
        user.id,
      );
    } catch (err) {
      if (err instanceof ConnectorError)
        return fail(409, { error: err.message });
      throw err;
    }
    return { success: true };
  },

  /**
   * Generate a pairing code (super admin). The code is returned once in
   * the action result and never stored; regenerating revokes the last.
   */
  pair: async ({ locals, platform, params, url }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "super_admin"))
      return fail(403, { error: m.admin_err_super_admin_only() });
    const env = platform?.env;
    if (!env?.DB) throw error(503, "Platform not ready");
    const manifest = getConnectorManifest(params.kind);
    if (!manifest?.createPairing)
      return fail(400, { error: m.admin_apps_err_no_pairing() });
    const siteName = (await locals.content.getSettings().catch(() => null))
      ?.siteName;
    try {
      const pairing = await manifest.createPairing(
        { env, content: locals.content },
        {
          siteUrl: url.origin,
          siteName: siteName || url.host,
          actorId: locals.user.id,
        },
      );
      return { pairing: { code: pairing.code, expiresAt: pairing.expiresAt } };
    } catch (err) {
      if (err instanceof ConnectorError)
        return fail(409, { error: err.message });
      throw err;
    }
  },

  productSync: async ({ request, locals, platform, params }) => {
    if (params.kind !== "tonbab")
      return fail(404, { error: m.admin_apps_err_not_supported() });
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    const fd = await request.formData();
    const saved = await saveProductSyncSettings(env.DB, {
      priceOwner: fd.get("price_owner") === "khaopad" ? "khaopad" : "tonbab",
      syncTitleDescription: fd.get("sync_title_description") === "on",
      hideWhenArchivedInTonbab: fd.get("hide_when_archived") === "on",
      autoCreateDrafts: fd.get("auto_create_drafts") === "on",
    });
    await logAudit(env.DB, user.id, "connector.update", install.id, {
      kind: install.kind,
      productSync: saved,
    });
    return { ok: true };
  },

  capabilities: async ({ request, locals, platform, params }) => {
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    const fd = await request.formData();
    await setCapabilities(
      env.DB,
      install,
      fd.getAll("capability").map(String),
      user.id,
    );
    return { ok: true };
  },

  syncNow: async ({ locals, platform, params }) => {
    const { env, install } = await loadInstall(locals, platform, params.kind);
    const manifest = getConnectorManifest(install.kind);
    if (!manifest?.syncNowJob)
      return fail(400, { error: m.admin_apps_err_no_manual_sync() });
    if (install.status !== "active") {
      return fail(400, { error: m.admin_apps_err_resume_first() });
    }
    const r = await enqueueJob(env.DB, {
      connectorId: install.id,
      kind: manifest.syncNowJob,
      payload: { trigger: "manual" },
      dedupeKey: "sync-now",
    });
    return { ok: true, deduped: r.deduped };
  },

  pause: async ({ locals, platform, params }) => {
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    await setPaused(env.DB, install, true, user.id);
    return { ok: true };
  },

  resume: async ({ locals, platform, params }) => {
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    await setPaused(env.DB, install, false, user.id);
    return { ok: true };
  },

  disconnect: async ({ locals, platform, params }) => {
    const { env, install, user } = await loadInstall(
      locals,
      platform,
      params.kind,
    );
    if (!hasRole(user, "super_admin"))
      return fail(403, { error: m.admin_err_super_admin_only() });
    await disconnectConnector(
      { env, content: locals.content },
      install,
      user.id,
    );
    return { ok: true };
  },
};
