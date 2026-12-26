/**
 * Admin API v1 (`/api/v1/admin/*`) — shared request plumbing.
 *
 * Every endpoint goes through {@link adminApi}, which gives it:
 *
 * - a `Request-Id` header on every response, echoed in error bodies;
 * - bearer-key auth with distinct 401 codes (`missing_key`,
 *   `invalid_key`, `key_revoked`, `key_expired`) and per-scope checks
 *   (403 `insufficient_scope`, `details.required`);
 * - a per-key rate limit (120 requests/minute) reported in
 *   `RateLimit-Limit` / `RateLimit-Remaining` / `RateLimit-Reset`, with
 *   429 + `Retry-After` when exceeded;
 * - for POST/PUT, a required `Idempotency-Key` (see ./idempotency.ts);
 * - one error shape: `{ error: { code, message, request_id, details } }`.
 *
 * Conventions match the connector contract: integer satang money,
 * ISO-8601 UTC timestamps, opaque ids, cursor pagination.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { scopeAllows, type ExplicitScope } from "$lib/api-scopes";
import { apiKeys, connectors } from "$lib/server/content/schema";
import type { ApiKeyRecord, ContentProvider } from "$lib/server/content/types";
import { withIdempotency } from "./idempotency";
import { AdminApiError, sha256Hex } from "./errors";

export { AdminApiError, sha256Hex };
export type { AdminApiErrorCode } from "./errors";

export const API_VERSION = "2026-12-25";
export const RATE_LIMIT_PER_MINUTE = 120;
const RATE_WINDOW_MS = 60_000;

export function newRequestId(): string {
  return `req_${nanoid(16)}`;
}

export function errorResponse(
  err: AdminApiError,
  requestId: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(
    JSON.stringify({
      error: {
        code: err.code,
        message: err.message,
        request_id: requestId,
        details: err.details,
      },
    }),
    {
      status: err.status,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "request-id": requestId,
        ...headers,
      },
    },
  );
}

export function jsonResponse(
  body: unknown,
  status: number,
  requestId: string,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
      "request-id": requestId,
      ...headers,
    },
  });
}

/**
 * Resolve the bearer key, distinguishing why a key is refused. The
 * content provider's `authenticateApiKey` collapses every failure to
 * null; connectors need to tell "revoked" from "typo".
 */
export async function authenticateAdminKey(
  db: D1Database,
  request: Request,
  now: Date = new Date(),
): Promise<ApiKeyRecord> {
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(\S+)\s*$/i);
  if (!match) {
    throw new AdminApiError(
      401,
      "missing_key",
      "Send the API key as `Authorization: Bearer <key>`.",
    );
  }
  const hash = await sha256Hex(match[1]);
  const row = await drizzle(db)
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.keyHash, hash))
    .get();
  if (!row) throw new AdminApiError(401, "invalid_key", "Unknown API key.");
  if (row.revokedAt) {
    throw new AdminApiError(401, "key_revoked", "This API key was revoked.");
  }
  if (row.expiresAt && row.expiresAt < now.toISOString()) {
    // A connector pairing key that was never activated has its own code,
    // so the remote side can tell the user to generate a new code.
    const pairing = await drizzle(db)
      .select({ id: connectors.id })
      .from(connectors)
      .where(
        and(eq(connectors.apiKeyId, row.id), eq(connectors.status, "pending")),
      )
      .get()
      .catch(() => null);
    if (pairing) {
      throw new AdminApiError(
        401,
        "pairing_expired",
        "This pairing code has expired. Generate a new one in Khao Pad.",
      );
    }
    throw new AdminApiError(401, "key_expired", "This API key has expired.");
  }
  let scopes: string[] = [];
  try {
    const parsed = JSON.parse(row.scopes);
    if (Array.isArray(parsed)) scopes = parsed.map(String);
  } catch {
    // A corrupt scopes column grants nothing.
  }
  // Best-effort last-used stamp; awaited so the query actually runs
  // (a drizzle builder does nothing until awaited), errors swallowed.
  await drizzle(db)
    .update(apiKeys)
    .set({ lastUsedAt: now.toISOString() })
    .where(eq(apiKeys.id, row.id))
    .run()
    .catch(() => {});
  return {
    id: row.id,
    label: row.label,
    prefix: row.prefix,
    scopes: scopes as ApiKeyRecord["scopes"],
    expiresAt: row.expiresAt,
    revokedAt: row.revokedAt,
    lastUsedAt: row.lastUsedAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
  };
}

/**
 * A connector's own key stops working on shop data while an admin has
 * paused that connector (`config.paused_by = "admin"`, see setPaused).
 * Its `connectors:self` routes (health, activate, deactivate) still
 * answer so the remote side can see why.
 */
export async function refuseAdminPausedConnectorKey(
  db: D1Database,
  keyId: string,
): Promise<void> {
  const row = await drizzle(db)
    .select({ config: connectors.config })
    .from(connectors)
    .where(and(eq(connectors.apiKeyId, keyId), eq(connectors.status, "paused")))
    .get()
    .catch(() => null);
  if (!row) return;
  let pausedBy: unknown = null;
  try {
    pausedBy = (JSON.parse(row.config ?? "{}") as Record<string, unknown>)
      .paused_by;
  } catch {
    // Unreadable config: treat as not admin-paused.
  }
  if (pausedBy === "admin") {
    throw new AdminApiError(
      409,
      "conflict",
      "This connection is paused in Khao Pad. An admin has to resume it.",
    );
  }
}

export function requireScope(key: ApiKeyRecord, scope: ExplicitScope): void {
  if (!scopeAllows(key.scopes, scope)) {
    throw new AdminApiError(
      403,
      "insufficient_scope",
      `This key needs ${scope}.`,
      { required: scope },
    );
  }
}

export type RateLimitState = {
  allowed: boolean;
  remaining: number;
  resetSeconds: number;
};

/**
 * Fixed one-minute window per key on the shared `auth_reset_throttle`
 * counter table (single statement, race-free). Fails open on a database
 * error: a throttle hiccup must not take a connector offline.
 */
export async function claimRateLimit(
  db: D1Database,
  keyId: string,
  now: number = Date.now(),
  limit: number = RATE_LIMIT_PER_MINUTE,
): Promise<RateLimitState> {
  const windowStart = now - (now % RATE_WINDOW_MS);
  const resetSeconds = Math.max(
    1,
    Math.ceil((windowStart + RATE_WINDOW_MS - now) / 1000),
  );
  try {
    const row = await db
      .prepare(
        `INSERT INTO auth_reset_throttle (key, last_sent_at, send_count)
         VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET
           send_count = CASE
             WHEN auth_reset_throttle.last_sent_at = ?2
               THEN auth_reset_throttle.send_count + 1
             ELSE 1 END,
           last_sent_at = ?2
         RETURNING send_count`,
      )
      .bind(`admin-api:${keyId}`, windowStart)
      .first<{ send_count: number }>();
    const count = row?.send_count ?? 1;
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetSeconds,
    };
  } catch (err) {
    console.warn("[admin-api] rate-limit claim failed — failing open", err);
    return { allowed: true, remaining: limit, resetSeconds };
  }
}

export type AdminApiContext = {
  request: Request;
  url: URL;
  db: D1Database;
  /** Full Worker env (secrets, bindings) for services that need it. */
  env: App.Platform["env"];
  platform: App.Platform | undefined;
  content: ContentProvider;
  key: ApiKeyRecord;
  requestId: string;
  /** Raw request body (POST/PUT), already read once. */
  rawBody: string;
  /** Parsed JSON body; throws invalid_request when it isn't JSON. */
  json<T = unknown>(): T;
};

type HandlerResult = {
  status?: number;
  body: unknown;
  headers?: Record<string, string>;
};

export type AdminApiOptions = {
  /**
   * Required scope. `connectors:self` means "the key a connector was
   * issued": the handler must check the key owns the connector it acts on.
   */
  scope: ExplicitScope | "connectors:self";
  /** Mutations need an Idempotency-Key. Defaults true for POST/PUT. */
  idempotent?: boolean;
  /** Largest accepted body, in bytes. */
  maxBodyBytes?: number;
};

type EventLike = {
  request: Request;
  url: URL;
  platform?: Readonly<App.Platform>;
  locals: { content: ContentProvider };
};

/**
 * Wrap an endpoint handler with auth, scope, rate limit, idempotency
 * and the standard error format.
 */
export function adminApi(
  options: AdminApiOptions,
  handler: (ctx: AdminApiContext) => Promise<HandlerResult>,
) {
  return async (event: EventLike): Promise<Response> => {
    const requestId = newRequestId();
    let rateHeaders: Record<string, string> = {};
    try {
      const env = event.platform?.env;
      const db = env?.DB;
      if (!env || !db) {
        throw new AdminApiError(503, "unavailable", "Platform not ready.");
      }
      const key = await authenticateAdminKey(db, event.request);

      const rate = await claimRateLimit(db, key.id);
      rateHeaders = {
        "ratelimit-limit": String(RATE_LIMIT_PER_MINUTE),
        "ratelimit-remaining": String(rate.remaining),
        "ratelimit-reset": String(rate.resetSeconds),
      };
      if (!rate.allowed) {
        return errorResponse(
          new AdminApiError(
            429,
            "rate_limited",
            `Rate limit of ${RATE_LIMIT_PER_MINUTE} requests per minute exceeded.`,
          ),
          requestId,
          { ...rateHeaders, "retry-after": String(rate.resetSeconds) },
        );
      }

      if (options.scope !== "connectors:self") {
        requireScope(key, options.scope);
        await refuseAdminPausedConnectorKey(db, key.id);
      }

      const method = event.request.method.toUpperCase();
      const mutating = method === "POST" || method === "PUT";
      const maxBytes = options.maxBodyBytes ?? 256 * 1024;
      const rawBody = mutating ? await event.request.text() : "";
      if (new TextEncoder().encode(rawBody).length > maxBytes) {
        throw new AdminApiError(
          413,
          "too_large",
          `Request body exceeds ${maxBytes} bytes.`,
        );
      }

      let parsed: unknown;
      let parsedOnce = false;
      const ctx: AdminApiContext = {
        request: event.request,
        url: event.url,
        db,
        env,
        platform: event.platform as App.Platform | undefined,
        content: event.locals.content,
        key,
        requestId,
        rawBody,
        json<T>() {
          if (!parsedOnce) {
            try {
              parsed = JSON.parse(rawBody);
            } catch {
              throw new AdminApiError(
                400,
                "invalid_request",
                "Request body must be JSON.",
              );
            }
            parsedOnce = true;
          }
          return parsed as T;
        },
      };

      const run = async () => {
        const r = await handler(ctx);
        return { status: r.status ?? 200, body: r.body, headers: r.headers };
      };

      const useIdempotency = mutating && options.idempotent !== false;
      const result = useIdempotency
        ? await withIdempotency(
            db,
            {
              keyId: key.id,
              idempotencyKey: event.request.headers.get("idempotency-key"),
              method,
              path: event.url.pathname,
              rawBody,
            },
            run,
          )
        : { ...(await run()), replayed: false };

      return jsonResponse(result.body, result.status, requestId, {
        ...rateHeaders,
        ...(result.headers ?? {}),
        ...(result.replayed ? { "idempotent-replayed": "true" } : {}),
      });
    } catch (err) {
      if (err instanceof AdminApiError) {
        return errorResponse(err, requestId, rateHeaders);
      }
      console.error(`[admin-api] ${requestId} unhandled error`, err);
      return errorResponse(
        new AdminApiError(500, "internal_error", "Unexpected server error."),
        requestId,
        rateHeaders,
      );
    }
  };
}
