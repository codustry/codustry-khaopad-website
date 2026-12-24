/**
 * /admin/oauth/authorize — consent screen for MCP clients (Claude,
 * ChatGPT, …). The admin layout has already required a staff session.
 * Approve issues a single-use authorization code bound to the client,
 * redirect URI, PKCE challenge and this site's /mcp resource.
 */
import { error } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { OAuthStore, parseScopes } from "$lib/server/mcp/oauth";
import { resourceUrl } from "$lib/server/mcp/http";
import type { Actions, PageServerLoad } from "./$types";

async function validate(url: URL, d1: D1Database) {
  const q = url.searchParams;
  const store = new OAuthStore(d1);
  const client = await store.getClient(q.get("client_id") ?? "");
  const redirectUri = q.get("redirect_uri") ?? "";
  if (!client || !store.redirectUris(client).includes(redirectUri)) {
    throw error(400, "Unknown application or redirect address.");
  }
  const challenge = q.get("code_challenge") ?? "";
  if (
    !/^[A-Za-z0-9\-_]{43,128}$/.test(challenge) ||
    q.get("code_challenge_method") !== "S256"
  ) {
    throw error(400, "PKCE (S256) is required.");
  }
  return {
    store,
    client,
    redirectUri,
    challenge,
    state: q.get("state"),
    scopes: parseScopes(q.get("scope")),
  };
}

/**
 * The URL to send the browser back to. Returned as data, not thrown as
 * a redirect: the admin CSP has `form-action 'self'`, and browsers apply
 * that to redirects that follow a form POST, so a 303 to claude.ai (or a
 * loopback / app-scheme URI) would be blocked. The page navigates there
 * itself, with a plain link as the no-JS fallback.
 */
function backTo(redirectUri: string, params: Record<string, string | null>) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v) u.searchParams.set(k, v);
  return { redirectTo: u.toString(), redirectHost: u.host || u.protocol };
}

export const load: PageServerLoad = async ({ url, platform, locals }) => {
  const env = platform?.env;
  if (!env?.DB) throw error(503, "Platform not ready");
  if (!locals.user || !hasRole(locals.user, "author"))
    throw error(403, "Staff only.");
  const v = await validate(url, env.DB);
  return {
    clientName: v.client.name,
    redirectHost: new URL(v.redirectUri).host,
    scopes: v.scopes,
    userName: locals.user.name,
    userRole: locals.user.role,
    site: url.host,
    // Form actions post to `?/approve&<these params>` so the action sees
    // the same request it is approving.
    query: url.searchParams.toString(),
  };
};

export const actions: Actions = {
  approve: async ({ url, platform, locals }) => {
    const env = platform?.env;
    if (!env?.DB) throw error(503, "Platform not ready");
    if (!locals.user || !hasRole(locals.user, "author"))
      throw error(403, "Staff only.");
    const v = await validate(url, env.DB);
    const code = await v.store.createCode({
      clientId: v.client.id,
      userId: locals.user.id,
      redirectUri: v.redirectUri,
      scopes: v.scopes,
      codeChallenge: v.challenge,
      resource: resourceUrl(url),
    });
    return backTo(v.redirectUri, { code, state: v.state, iss: url.origin });
  },
  deny: async ({ url, platform }) => {
    const env = platform?.env;
    if (!env?.DB) throw error(503, "Platform not ready");
    const v = await validate(url, env.DB);
    return backTo(v.redirectUri, {
      error: "access_denied",
      error_description: "The user declined",
      state: v.state,
    });
  },
};
