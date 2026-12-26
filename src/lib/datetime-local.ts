/**
 * Helpers for `<input type="datetime-local">` round-trips.
 *
 * A datetime-local value (`YYYY-MM-DDTHH:mm`) carries no time zone. The
 * admin forms display stored ISO instants in the *browser's* zone, so the
 * server must interpret the submitted value in that same zone — not its
 * own (Workers run in UTC). Parsing it with `new Date(value)` on the server
 * shifted `published_at` by the editor's UTC offset on every save.
 *
 * The forms therefore post the browser's `getTimezoneOffset()` for the
 * chosen instant next to the value, and the server converts with
 * {@link parseDateTimeLocal}. Without that field (JS disabled) the value
 * is read as UTC, which matches what SSR rendered, so a save still
 * round-trips without drift.
 */

const LOCAL_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,3})?)?$/;

/** Name of the hidden form field that carries the browser's offset. */
export const TZ_OFFSET_FIELD = "tz_offset";

/**
 * Format an ISO instant for a datetime-local input in the current runtime's
 * zone (the browser, after hydration). Returns `null` for missing/invalid.
 */
export function isoToLocalInput(iso: string | null | undefined): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number) => n.toString().padStart(2, "0");
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

/**
 * The value to put in the hidden {@link TZ_OFFSET_FIELD} input: the
 * runtime's UTC offset (in `getTimezoneOffset()` minutes) at the instant
 * the local value names, so DST transitions are handled.
 */
export function localInputOffset(local: string | null | undefined): number {
  const d = local ? new Date(local) : new Date();
  const t = d.getTime();
  return Number.isNaN(t)
    ? new Date().getTimezoneOffset()
    : d.getTimezoneOffset();
}

export type ParsedDateTimeLocal =
  { ok: true; iso: string | null } | { ok: false };

/**
 * Convert a datetime-local value plus the browser's `getTimezoneOffset()`
 * (minutes; UTC = local + offset) into an ISO instant.
 *
 * - empty value -> `{ ok: true, iso: null }`
 * - unparseable value -> `{ ok: false }` (callers return 400, not 500)
 * - missing/invalid offset -> the value is read as UTC
 */
export function parseDateTimeLocal(
  value: string | null | undefined,
  offsetRaw?: string | number | null,
): ParsedDateTimeLocal {
  const v = (value ?? "").trim();
  if (!v) return { ok: true, iso: null };
  const m = LOCAL_RE.exec(v);
  if (!m) return { ok: false };
  const [, y, mo, d, h, mi, s] = m;
  const year = Number(y);
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  const minute = Number(mi);
  const second = s ? Number(s) : 0;
  if (month < 1 || month > 12 || day < 1 || day > 31) return { ok: false };
  if (hour > 23 || minute > 59 || second > 59) return { ok: false };
  const utc = Date.UTC(year, month - 1, day, hour, minute, second);
  const check = new Date(utc);
  // Reject rollovers such as 2026-02-31.
  if (check.getUTCDate() !== day || check.getUTCMonth() !== month - 1) {
    return { ok: false };
  }
  let offset = 0;
  const raw =
    typeof offsetRaw === "number" ? offsetRaw : String(offsetRaw ?? "").trim();
  if (raw !== "") {
    const n = Number(raw);
    // Real offsets are within ±14h; anything else is ignored.
    if (Number.isInteger(n) && Math.abs(n) <= 14 * 60) offset = n;
  }
  return { ok: true, iso: new Date(utc + offset * 60_000).toISOString() };
}
