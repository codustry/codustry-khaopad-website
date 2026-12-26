/**
 * `Idempotency-Key` handling for Admin API mutations.
 *
 * - The header is required on POST/PUT (400 `invalid_request` without it).
 * - The first request with a key runs and its response (status + body)
 *   is stored against (API key, Idempotency-Key) for 24 hours.
 * - A retry with the same key and the same method, path and body gets
 *   the stored response back, flagged `replayed` (the endpoint adds
 *   `Idempotent-Replayed: true`). The handler does not run again.
 * - The same key with a different request is refused with 422
 *   `idempotency_key_reused`.
 * - While the first request is still running, a concurrent retry gets
 *   409 `conflict` and should retry shortly.
 * - A handler that throws, or answers 5xx, leaves no stored response, so
 *   the client's retry runs it again.
 */
import { AdminApiError, sha256Hex } from "./errors";

export const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_KEY_LENGTH = 255;
/** Status stored while the first request is running. */
const IN_PROGRESS = 0;

type Result = {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
};

export async function withIdempotency(
  db: D1Database,
  req: {
    keyId: string;
    idempotencyKey: string | null;
    method: string;
    path: string;
    rawBody: string;
  },
  run: () => Promise<Result>,
  now: number = Date.now(),
): Promise<Result & { replayed: boolean }> {
  const idemKey = req.idempotencyKey?.trim() ?? "";
  if (!idemKey) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "Send an Idempotency-Key header with every POST and PUT.",
      { header: "Idempotency-Key" },
    );
  }
  if (idemKey.length > MAX_KEY_LENGTH) {
    throw new AdminApiError(
      400,
      "invalid_request",
      `Idempotency-Key must be at most ${MAX_KEY_LENGTH} characters.`,
      { header: "Idempotency-Key" },
    );
  }

  const requestHash = await sha256Hex(
    `${req.method}\n${req.path}\n${req.rawBody}`,
  );
  const cutoff = new Date(now - IDEMPOTENCY_TTL_MS).toISOString();

  // Expired rows are dead weight and must not block a reused key.
  await db
    .prepare(`DELETE FROM api_idempotency_keys WHERE created_at < ?1`)
    .bind(cutoff)
    .run();

  const claimed = await db
    .prepare(
      `INSERT INTO api_idempotency_keys
         (api_key_id, idempotency_key, method, path, request_hash, status, response_body, created_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, '', ?7)
       ON CONFLICT(api_key_id, idempotency_key) DO NOTHING`,
    )
    .bind(
      req.keyId,
      idemKey,
      req.method,
      req.path,
      requestHash,
      IN_PROGRESS,
      new Date(now).toISOString(),
    )
    .run();

  if ((claimed.meta?.changes ?? 0) === 0) {
    const existing = await db
      .prepare(
        `SELECT request_hash, status, response_body FROM api_idempotency_keys
         WHERE api_key_id = ?1 AND idempotency_key = ?2`,
      )
      .bind(req.keyId, idemKey)
      .first<{ request_hash: string; status: number; response_body: string }>();
    if (!existing) {
      // Swept between the insert and the read: treat as a conflict and
      // let the client retry.
      throw new AdminApiError(409, "conflict", "Retry the request.");
    }
    if (existing.request_hash !== requestHash) {
      throw new AdminApiError(
        422,
        "idempotency_key_reused",
        "This Idempotency-Key was already used for a different request.",
      );
    }
    if (existing.status === IN_PROGRESS) {
      throw new AdminApiError(
        409,
        "conflict",
        "A request with this Idempotency-Key is still in progress. Retry shortly.",
      );
    }
    return {
      status: existing.status,
      body: JSON.parse(existing.response_body),
      replayed: true,
    };
  }

  const release = () =>
    db
      .prepare(
        `DELETE FROM api_idempotency_keys WHERE api_key_id = ?1 AND idempotency_key = ?2`,
      )
      .bind(req.keyId, idemKey)
      .run();

  let result: Result;
  try {
    result = await run();
  } catch (err) {
    // A 4xx AdminApiError is a definite answer: store it so a retry
    // gets the same answer. Anything else frees the key.
    if (err instanceof AdminApiError && err.status < 500) {
      await db
        .prepare(
          `UPDATE api_idempotency_keys SET status = ?3, response_body = ?4
           WHERE api_key_id = ?1 AND idempotency_key = ?2`,
        )
        .bind(
          req.keyId,
          idemKey,
          err.status,
          JSON.stringify({
            error: {
              code: err.code,
              message: err.message,
              details: err.details,
            },
          }),
        )
        .run();
    } else {
      await release();
    }
    throw err;
  }

  if (result.status >= 500) {
    await release();
  } else {
    await db
      .prepare(
        `UPDATE api_idempotency_keys SET status = ?3, response_body = ?4
         WHERE api_key_id = ?1 AND idempotency_key = ?2`,
      )
      .bind(req.keyId, idemKey, result.status, JSON.stringify(result.body))
      .run();
  }
  return { ...result, replayed: false };
}
