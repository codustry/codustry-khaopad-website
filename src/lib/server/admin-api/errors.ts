/** Admin API error type and small shared helpers (no imports of core). */

export type AdminApiErrorCode =
  | "missing_key"
  | "invalid_key"
  | "key_revoked"
  | "key_expired"
  | "pairing_expired"
  | "insufficient_scope"
  | "invalid_request"
  | "not_found"
  | "sku_not_found"
  | "not_tracked"
  | "conflict"
  | "unsupported_feature"
  | "too_large"
  | "idempotency_key_required"
  | "idempotency_key_reused"
  | "idempotency_in_progress"
  | "rate_limited"
  | "unavailable"
  | "internal_error";

/** Throw from a handler to answer with the standard error body. */
export class AdminApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: AdminApiErrorCode,
    message: string,
    readonly details: Record<string, unknown> | null = null,
  ) {
    super(message);
    this.name = "AdminApiError";
  }
}

export async function sha256Hex(input: string): Promise<string> {
  const buf = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(input),
  );
  return Array.from(new Uint8Array(buf), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
