/**
 * /mcp — Model Context Protocol endpoint (streamable HTTP, stateless JSON).
 *
 * Auth: `Authorization: Bearer <token>` with an OAuth access token from
 * /oauth/token (Claude, ChatGPT) or an API key (Claude Code, scripts).
 * Unauthenticated calls get 401 + a WWW-Authenticate header pointing at
 * the RFC 9728 metadata, which is how MCP clients discover OAuth.
 *
 * Stateless: no Mcp-Session-Id is issued, so GET (server stream) and
 * DELETE (end session) answer 405 as the spec allows.
 */
import type { RequestHandler } from "./$types";
import { getEnabledPlugins } from "$lib/server/plugins/enabled";
import { claimThrottleSlot } from "$lib/server/throttle";
import {
  json,
  preflight,
  resourceUrl,
  unauthorized,
  CORS_HEADERS,
} from "$lib/server/mcp/http";
import { OAuthStore } from "$lib/server/mcp/oauth";
import { resolvePrincipal } from "$lib/server/mcp/principal";
import { handleBody, negotiateVersion, RPC } from "$lib/server/mcp/protocol";
import type { ToolContext } from "$lib/server/mcp/tools";

const MAX_BODY_BYTES = 256 * 1024;
const CALLS_PER_MINUTE = 60;

export const POST: RequestHandler = async ({
  request,
  url,
  platform,
  locals,
}) => {
  const env = platform?.env;
  if (!env?.DB || !locals.platformReady) {
    return json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: RPC.INTERNAL_ERROR, message: "Site not ready" },
      },
      503,
    );
  }

  const store = new OAuthStore(env.DB);
  const resource = resourceUrl(url);
  const auth = await resolvePrincipal({
    request,
    d1: env.DB,
    content: locals.content,
    resource,
    store,
  });
  if (!auth.ok)
    return unauthorized(
      url,
      auth.reason === "invalid" ? "invalid_token" : undefined,
    );

  const len = Number(request.headers.get("content-length") ?? "0");
  if (len > MAX_BODY_BYTES) {
    return json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: RPC.INVALID_REQUEST, message: "Request too large" },
      },
      413,
    );
  }
  let body: unknown;
  try {
    const text = await request.text();
    if (text.length > MAX_BODY_BYTES) {
      return json(
        {
          jsonrpc: "2.0",
          id: null,
          error: { code: RPC.INVALID_REQUEST, message: "Request too large" },
        },
        413,
      );
    }
    body = JSON.parse(text);
  } catch {
    return json(
      {
        jsonrpc: "2.0",
        id: null,
        error: { code: RPC.PARSE_ERROR, message: "Parse error" },
      },
      400,
    );
  }

  const principal = auth.principal;
  const isToolCall = (m: unknown) =>
    !!m &&
    typeof m === "object" &&
    (m as { method?: unknown }).method === "tools/call";
  const calls = Array.isArray(body)
    ? body.filter(isToolCall).length
    : isToolCall(body)
      ? 1
      : 0;
  for (let i = 0; i < calls; i++) {
    if (
      !(await claimThrottleSlot(env.DB, `mcp:${principal.credentialId}`, {
        max: CALLS_PER_MINUTE,
        windowMs: 60_000,
      }))
    ) {
      return json(
        {
          jsonrpc: "2.0",
          id: null,
          error: {
            code: -32029,
            message: "Rate limit: 60 tool calls per minute",
          },
        },
        429,
        { "retry-after": "60" },
      );
    }
  }

  let shopCache: boolean | null = null;
  const ctx: ToolContext = {
    principal,
    content: locals.content,
    d1: env.DB,
    origin: url.origin,
    platform: platform ?? undefined,
    shopEnabled: async () => {
      if (shopCache === null)
        shopCache = (await getEnabledPlugins(locals.content)).includes("shop");
      return shopCache;
    },
  };

  const protocolVersion = negotiateVersion(
    request.headers.get("mcp-protocol-version") ?? undefined,
  );
  const result = await handleBody(body, ctx, { protocolVersion });
  if (calls > 0 && principal.via === "oauth")
    await store.touchGrant(principal.credentialId);
  if (result === null) {
    return new Response(null, {
      status: 202,
      headers: { ...CORS_HEADERS, "cache-control": "no-store" },
    });
  }
  return json(result, 200, { "mcp-protocol-version": protocolVersion });
};

const notAllowed = () =>
  new Response(null, {
    status: 405,
    headers: {
      ...CORS_HEADERS,
      allow: "POST, OPTIONS",
      "cache-control": "no-store",
    },
  });

export const GET: RequestHandler = notAllowed;
export const DELETE: RequestHandler = notAllowed;
export const OPTIONS: RequestHandler = () => preflight();
