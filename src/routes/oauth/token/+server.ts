/**
 * POST /oauth/token — authorization_code (PKCE S256) and refresh_token
 * grants. Form-encoded per RFC 6749; JSON is accepted too because some
 * MCP clients send it.
 */
import type { RequestHandler } from "./$types";
import { json, preflight, resourceUrl } from "$lib/server/mcp/http";
import { OAuthError, OAuthStore } from "$lib/server/mcp/oauth";

async function readParams(request: Request): Promise<Record<string, string>> {
  const type = request.headers.get("content-type") ?? "";
  if (type.includes("application/json")) {
    const body = (await request.json()) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(body ?? {}).filter(([, v]) => typeof v === "string") as [
        string,
        string,
      ][],
    );
  }
  const text = await request.text();
  return Object.fromEntries(new URLSearchParams(text));
}

function basicAuth(request: Request): { id: string; secret: string } | null {
  const h = request.headers.get("authorization") ?? "";
  const m = h.match(/^Basic\s+(.+)$/i);
  if (!m) return null;
  try {
    const [id, ...rest] = atob(m[1]).split(":");
    return {
      id: decodeURIComponent(id),
      secret: decodeURIComponent(rest.join(":")),
    };
  } catch {
    return null;
  }
}

export const POST: RequestHandler = async ({ request, platform, url }) => {
  const env = platform?.env;
  if (!env?.DB) return json({ error: "temporarily_unavailable" }, 503);
  let p: Record<string, string>;
  try {
    p = await readParams(request);
  } catch {
    return json(
      { error: "invalid_request", error_description: "unreadable body" },
      400,
    );
  }
  const basic = basicAuth(request);
  const clientId = basic?.id ?? p.client_id;
  const clientSecret = basic?.secret ?? p.client_secret ?? null;
  const store = new OAuthStore(env.DB);
  // Tokens are always bound to this server's /mcp resource. A client
  // asking for any other resource is refused rather than silently rebound.
  const resource = resourceUrl(url);
  if (p.resource && p.resource.replace(/\/$/, "") !== resource) {
    return json(
      { error: "invalid_target", error_description: "unknown resource" },
      400,
    );
  }
  try {
    if (!clientId)
      throw new OAuthError("invalid_client", "client_id is required", 401);
    const client = await store.authenticateClient(clientId, clientSecret);
    if (p.grant_type === "authorization_code") {
      if (!p.code || !p.redirect_uri || !p.code_verifier) {
        throw new OAuthError(
          "invalid_request",
          "code, redirect_uri and code_verifier are required",
        );
      }
      const tokens = await store.exchangeCode({
        client,
        code: p.code,
        redirectUri: p.redirect_uri,
        codeVerifier: p.code_verifier,
        resource,
      });
      return json(tokens, 200, { pragma: "no-cache" });
    }
    if (p.grant_type === "refresh_token") {
      if (!p.refresh_token)
        throw new OAuthError("invalid_request", "refresh_token is required");
      const tokens = await store.refresh({
        client,
        refreshToken: p.refresh_token,
        resource,
      });
      return json(tokens, 200, { pragma: "no-cache" });
    }
    throw new OAuthError(
      "unsupported_grant_type",
      "grant_type must be authorization_code or refresh_token",
    );
  } catch (err) {
    if (err instanceof OAuthError) {
      return json(
        { error: err.code, error_description: err.message },
        err.status,
      );
    }
    throw err;
  }
};

export const OPTIONS: RequestHandler = () => preflight();
