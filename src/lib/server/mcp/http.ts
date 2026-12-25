/**
 * HTTP helpers shared by /mcp, /oauth/* and the /.well-known metadata.
 *
 * CORS is open (`*`) on these endpoints on purpose: they authenticate
 * with bearer tokens only, never cookies, so a cross-origin page gains
 * nothing it could not do with the token itself — and browser-based MCP
 * clients (e.g. the MCP Inspector) need it.
 */
import { OAUTH_SCOPES } from "./oauth";

export function resourceUrl(url: URL): string {
  return `${url.origin}/mcp`;
}

export function issuer(url: URL): string {
  return url.origin;
}

export const CORS_HEADERS: Record<string, string> = {
  "access-control-allow-origin": "*",
  "access-control-allow-methods": "GET, POST, DELETE, OPTIONS",
  "access-control-allow-headers":
    "authorization, content-type, accept, mcp-protocol-version, mcp-session-id, last-event-id",
  "access-control-expose-headers":
    "www-authenticate, mcp-protocol-version, mcp-session-id",
  "access-control-max-age": "86400",
};

export function json(
  body: unknown,
  status = 200,
  extra: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      ...CORS_HEADERS,
      ...extra,
    },
  });
}

export function preflight(): Response {
  return new Response(null, {
    status: 204,
    headers: { ...CORS_HEADERS, "cache-control": "no-store" },
  });
}

export function protectedResourceMetadata(url: URL) {
  return {
    resource: resourceUrl(url),
    authorization_servers: [issuer(url)],
    scopes_supported: [...OAUTH_SCOPES],
    bearer_methods_supported: ["header"],
    resource_name: "Khao Pad",
    resource_documentation:
      "https://github.com/codustry/khaopad/blob/main/docs/mcp.md",
  };
}

export function authorizationServerMetadata(url: URL) {
  const base = issuer(url);
  return {
    issuer: base,
    authorization_endpoint: `${base}/oauth/authorize`,
    token_endpoint: `${base}/oauth/token`,
    registration_endpoint: `${base}/oauth/register`,
    scopes_supported: [...OAUTH_SCOPES],
    response_types_supported: ["code"],
    response_modes_supported: ["query"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: [
      "none",
      "client_secret_post",
      "client_secret_basic",
    ],
    code_challenge_methods_supported: ["S256"],
    service_documentation:
      "https://github.com/codustry/khaopad/blob/main/docs/mcp.md",
  };
}

/** RFC 9728 §5.1 challenge pointing clients at the metadata. */
export function unauthorized(url: URL, error?: "invalid_token"): Response {
  const meta = `${url.origin}/.well-known/oauth-protected-resource/mcp`;
  const challenge =
    `Bearer resource_metadata="${meta}"` +
    (error
      ? `, error="${error}", error_description="The access token is invalid or expired"`
      : "");
  return json(
    {
      jsonrpc: "2.0",
      id: null,
      error: {
        code: -32001,
        message: error ? "Invalid or expired token" : "Authentication required",
      },
    },
    401,
    { "www-authenticate": challenge },
  );
}
