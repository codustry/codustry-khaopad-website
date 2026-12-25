/**
 * POST /oauth/register — OAuth 2.0 Dynamic Client Registration (RFC 7591).
 * Claude ("register automatically") and other MCP clients call this
 * before the first authorization. Throttled per IP.
 */
import type { RequestHandler } from "./$types";
import { claimThrottleSlot } from "$lib/server/throttle";
import { json, preflight } from "$lib/server/mcp/http";
import { OAuthError, OAuthStore } from "$lib/server/mcp/oauth";

export const POST: RequestHandler = async ({
  request,
  platform,
  getClientAddress,
}) => {
  const env = platform?.env;
  if (!env?.DB) return json({ error: "temporarily_unavailable" }, 503);
  let ip = "unknown";
  try {
    ip = request.headers.get("cf-connecting-ip") ?? getClientAddress();
  } catch {
    // getClientAddress throws in some test/dev adapters.
  }
  if (
    !(await claimThrottleSlot(env.DB, `oauth-register:${ip}`, {
      max: 20,
      windowMs: 3600_000,
    }))
  ) {
    return json(
      { error: "slow_down", error_description: "too many registrations" },
      429,
      { "retry-after": "3600" },
    );
  }
  let meta: unknown;
  try {
    meta = await request.json();
  } catch {
    return json(
      {
        error: "invalid_client_metadata",
        error_description: "body must be JSON",
      },
      400,
    );
  }
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) {
    return json(
      {
        error: "invalid_client_metadata",
        error_description: "body must be a JSON object",
      },
      400,
    );
  }
  try {
    const client = await new OAuthStore(env.DB).registerClient(
      meta as Record<string, unknown>,
    );
    return json(client, 201);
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
