/**
 * Cursor pagination for Admin API list endpoints.
 *
 * - `limit`: 1–100, default 50.
 * - With `updated_since=<ISO>`: rows with `updated_at >= updated_since`,
 *   OLDEST first, ties broken by id. This is the incremental-sync mode;
 *   clients re-read with an overlap and dedupe by id.
 * - Without it: newest first (for browsing).
 * - `cursor`: opaque, encodes the last row's `(updated_at, id)` and the
 *   direction, so a cursor from one mode cannot be replayed in the other.
 *
 * Responses: `{ data, has_more, next_cursor }`.
 */
import type { SQL } from "drizzle-orm";
import type { SQLiteColumn } from "drizzle-orm/sqlite-core";
import { AdminApiError } from "./errors";

export const DEFAULT_LIMIT = 50;
export const MAX_LIMIT = 100;

export type ListParams = {
  limit: number;
  updatedSince: string | null;
  order: "asc" | "desc";
  after: { u: string; i: string } | null;
};

export type Page<T> = {
  data: T[];
  has_more: boolean;
  next_cursor: string | null;
};

type CursorPayload = { u: string; i: string; d: "a" | "d" };

function b64urlEncode(s: string): string {
  const bytes = new TextEncoder().encode(s);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function b64urlDecode(s: string): string {
  const pad = s.length % 4 === 0 ? "" : "=".repeat(4 - (s.length % 4));
  const bin = atob(s.replace(/-/g, "+").replace(/_/g, "/") + pad);
  return new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
}

export function encodeCursor(p: CursorPayload): string {
  return b64urlEncode(JSON.stringify(p));
}

export function decodeCursor(raw: string): CursorPayload {
  try {
    const p = JSON.parse(b64urlDecode(raw)) as Partial<CursorPayload>;
    if (
      typeof p.u === "string" &&
      typeof p.i === "string" &&
      (p.d === "a" || p.d === "d")
    ) {
      return p as CursorPayload;
    }
  } catch {
    // fall through
  }
  throw new AdminApiError(400, "invalid_request", "Invalid cursor.", {
    param: "cursor",
  });
}

const ISO_RE =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,6})?)?(Z|[+-]\d{2}:\d{2})$/;

/** Normalise an ISO-8601 timestamp to the `toISOString()` form we store. */
export function parseIsoParam(value: string, param: string): string {
  const t = ISO_RE.test(value) ? Date.parse(value) : NaN;
  if (Number.isNaN(t)) {
    throw new AdminApiError(
      400,
      "invalid_request",
      `${param} must be an ISO-8601 timestamp, e.g. 2026-12-25T00:00:00Z.`,
      { param },
    );
  }
  return new Date(t).toISOString();
}

export function parseListParams(url: URL): ListParams {
  const rawLimit = url.searchParams.get("limit");
  let limit = DEFAULT_LIMIT;
  if (rawLimit !== null) {
    limit = Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
      throw new AdminApiError(
        400,
        "invalid_request",
        `limit must be an integer from 1 to ${MAX_LIMIT}.`,
        { param: "limit" },
      );
    }
  }
  const rawSince = url.searchParams.get("updated_since");
  const updatedSince = rawSince
    ? parseIsoParam(rawSince, "updated_since")
    : null;
  const order = updatedSince ? "asc" : "desc";

  const rawCursor = url.searchParams.get("cursor");
  let after: ListParams["after"] = null;
  if (rawCursor) {
    const c = decodeCursor(rawCursor);
    if ((c.d === "a") !== (order === "asc")) {
      throw new AdminApiError(
        400,
        "invalid_request",
        "This cursor belongs to a different sort order; keep the same updated_since.",
        { param: "cursor" },
      );
    }
    after = { u: c.u, i: c.i };
  }
  return { limit, updatedSince, order, after };
}

/**
 * Keyset condition for the row after the cursor:
 * asc  → (u > cu) OR (u = cu AND id > ci)
 * desc → (u < cu) OR (u = cu AND id < ci)
 */
export function cursorWhere(
  params: ListParams,
  updatedCol: SQLiteColumn,
  idCol: SQLiteColumn,
  ops: {
    gt: (a: SQLiteColumn, b: unknown) => SQL;
    lt: (a: SQLiteColumn, b: unknown) => SQL;
    eq: (a: SQLiteColumn, b: unknown) => SQL;
    and: (...c: SQL[]) => SQL | undefined;
    or: (...c: (SQL | undefined)[]) => SQL | undefined;
  },
): SQL | undefined {
  if (!params.after) return undefined;
  const { u, i } = params.after;
  const cmp = params.order === "asc" ? ops.gt : ops.lt;
  return ops.or(
    cmp(updatedCol, u),
    ops.and(ops.eq(updatedCol, u), cmp(idCol, i)),
  );
}

/** Trim the `limit + 1` probe row and build the next cursor. */
export function pageFromRows<R>(
  rows: R[],
  params: ListParams,
  key: (r: R) => { u: string; i: string },
): { rows: R[]; has_more: boolean; next_cursor: string | null } {
  const has_more = rows.length > params.limit;
  const kept = has_more ? rows.slice(0, params.limit) : rows;
  const last = kept[kept.length - 1];
  return {
    rows: kept,
    has_more,
    next_cursor:
      has_more && last
        ? encodeCursor({ ...key(last), d: params.order === "asc" ? "a" : "d" })
        : null,
  };
}
