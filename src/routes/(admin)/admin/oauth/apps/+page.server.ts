/**
 * /admin/oauth/apps — AI apps (MCP clients) connected through OAuth.
 * Admins see and disconnect every connection; other staff see their own.
 */
import { error, fail } from "@sveltejs/kit";
import { inArray } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { users } from "$lib/server/content/schema";
import { logAudit } from "$lib/server/audit";
import { OAuthStore } from "$lib/server/mcp/oauth";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

export const load: PageServerLoad = async ({ platform, locals, url }) => {
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not ready");
  if (!locals.user) throw error(401, "Sign in first.");
  const admin = hasRole(locals.user, "admin");
  const grants = await new OAuthStore(env.DB).listGrants(
    admin ? undefined : locals.user.id,
  );
  const ids = [...new Set(grants.map((g) => g.userId))];
  const names = ids.length
    ? await drizzle(env.DB)
        .select({ id: users.id, name: users.name })
        .from(users)
        .where(inArray(users.id, ids))
        .all()
    : [];
  const byId = new Map(names.map((n) => [n.id, n.name]));
  return {
    grants: grants.map((g) => ({ ...g, userName: byId.get(g.userId) ?? "—" })),
    mcpUrl: `${url.origin}/mcp`,
    showUser: admin,
  };
};

export const actions: Actions = {
  revoke: async ({ request, platform, locals }) => {
    const env = platform?.env;
    if (!env?.DB) throw error(503, "Platform not ready");
    if (!locals.user) throw error(401, "Sign in first.");
    const id = String((await request.formData()).get("id") ?? "");
    if (!id) return fail(400, { error: "Missing id" });
    const store = new OAuthStore(env.DB);
    const ok = await store.revokeGrant(
      id,
      hasRole(locals.user, "admin") ? undefined : locals.user.id,
    );
    if (!ok) return fail(404, { error: m.admin_err_not_found() });
    await logAudit(env.DB, locals.user.id, "mcp.disconnect", id, {});
    return { revoked: id };
  },
};
