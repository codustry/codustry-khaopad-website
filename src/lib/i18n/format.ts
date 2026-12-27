/**
 * Locale-aware formatters for the admin: money, dates and plain numbers.
 *
 * One place for these so every screen writes `฿1,804.80` and
 * "Today 17:07" the same way, in English and in Thai. Before this,
 * shop screens printed `THB 1,804.80` (the en-US currency code form)
 * and `12/24/2026, 5:07:00 PM` (US order, seconds, 12-hour clock).
 *
 * Rules (shared with the storefront where it overlaps):
 * - Money is always the baht sign, in both locales. The `THB` code is
 *   for exports and machine-readable output only.
 * - 24-hour clock and the Gregorian year in both locales. Thai
 *   `Intl` defaults to the Buddhist calendar (2569), which is not what
 *   staff expect in an admin list and breaks year-over-year scanning.
 * - Dates are shown in the admin time zone (Asia/Bangkok by default),
 *   not the runtime's. The page is rendered on a Worker in UTC and then
 *   hydrated in the browser; formatting in a fixed zone keeps the two
 *   identical and keeps "Today" meaning the shop's day.
 *
 * Pure functions with an explicit `locale` argument: callers pass
 * `getLocale()` from the Paraglide runtime, and tests pass a fixed
 * `now` so relative labels are deterministic.
 */

export type FormatLocale = "en" | "th" | (string & {});

/** Admin time zone. Thai-first engine, so the shop's own day. */
export const ADMIN_TIME_ZONE = "Asia/Bangkok";

function intlLocale(locale: FormatLocale): string {
  // `-u-ca-gregory` keeps Thai on the Gregorian year (2026, not 2569).
  return locale === "th" ? "th-TH-u-ca-gregory" : "en-GB";
}

const cache = new Map<string, Intl.NumberFormat | Intl.DateTimeFormat>();

function numberFormat(
  locale: FormatLocale,
  options: Intl.NumberFormatOptions,
): Intl.NumberFormat {
  const key = `n|${locale}|${JSON.stringify(options)}`;
  let f = cache.get(key) as Intl.NumberFormat | undefined;
  if (!f) {
    f = new Intl.NumberFormat(intlLocale(locale), options);
    cache.set(key, f);
  }
  return f;
}

function dateFormat(
  locale: FormatLocale,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `d|${locale}|${JSON.stringify(options)}`;
  let f = cache.get(key) as Intl.DateTimeFormat | undefined;
  if (!f) {
    f = new Intl.DateTimeFormat(intlLocale(locale), options);
    cache.set(key, f);
  }
  return f;
}

// ─── Numbers and money ──────────────────────────────────────

/** `1234567` → "1,234,567" (both locales group with commas). */
export function formatNumber(
  value: number | null | undefined,
  locale: FormatLocale,
): string {
  if (value == null || Number.isNaN(value)) return "—";
  return numberFormat(locale, { maximumFractionDigits: 2 }).format(value);
}

/**
 * Integer satang → "฿1,804.80". Negative amounts keep the sign in
 * front ("-฿50.00"), which is how both locales read refunds.
 */
export function formatMoney(
  satang: number | null | undefined,
  locale: FormatLocale,
): string {
  if (satang == null || Number.isNaN(satang)) return "—";
  return numberFormat(locale, {
    style: "currency",
    currency: "THB",
    currencyDisplay: "narrowSymbol",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(satang / 100);
}

/** `0.1234` → "12.3%". */
export function formatPercent(
  ratio: number | null | undefined,
  locale: FormatLocale,
): string {
  if (ratio == null || Number.isNaN(ratio)) return "—";
  return numberFormat(locale, {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(ratio);
}

// ─── Dates ──────────────────────────────────────────────────

type DateInput = string | number | Date | null | undefined;

function toDate(value: DateInput): Date | null {
  if (value == null || value === "") return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** Calendar day number (days since epoch) of `d` in `timeZone`. */
function dayNumber(d: Date, timeZone: string): number {
  const parts = dateFormat("en", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(d);
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  return Math.floor(
    Date.UTC(get("year"), get("month") - 1, get("day")) / 86_400_000,
  );
}

function yearOf(d: Date, timeZone: string): string {
  return dateFormat("en", { timeZone, year: "numeric" }).format(d);
}

export type AdminDateOptions = {
  /** Reference "now" for Today / Yesterday. Defaults to the current time. */
  now?: Date;
  /** Append the time to dates older than yesterday ("24 Dec, 17:07"). */
  withTime?: boolean;
  timeZone?: string;
};

/**
 * Compact, scannable date for lists and metadata lines:
 * - today → "Today 17:07" / "วันนี้ 17:07"
 * - yesterday → "Yesterday 18:14" / "เมื่อวาน 18:14"
 * - this year → "24 Dec" / "24 ธ.ค."
 * - other years → "24 Dec 2025" / "24 ธ.ค. 2025"
 */
export function formatAdminDate(
  value: DateInput,
  locale: FormatLocale,
  options: AdminDateOptions = {},
): string {
  const d = toDate(value);
  if (!d) return "—";
  const timeZone = options.timeZone ?? ADMIN_TIME_ZONE;
  const now = options.now ?? new Date();
  const time = formatTime(d, locale, timeZone);
  const diff = dayNumber(now, timeZone) - dayNumber(d, timeZone);
  if (diff === 0) return `${locale === "th" ? "วันนี้" : "Today"} ${time}`;
  if (diff === 1) return `${locale === "th" ? "เมื่อวาน" : "Yesterday"} ${time}`;
  const sameYear = yearOf(d, timeZone) === yearOf(now, timeZone);
  const date = dateFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
  }).format(d);
  return options.withTime ? `${date}, ${time}` : date;
}

/**
 * Full timestamp for detail pages and audit trails, never relative:
 * "24 Dec 2026, 17:07" / "24 ธ.ค. 2026 17:07".
 */
export function formatDateTime(
  value: DateInput,
  locale: FormatLocale,
  options: { timeZone?: string } = {},
): string {
  const d = toDate(value);
  if (!d) return "—";
  const timeZone = options.timeZone ?? ADMIN_TIME_ZONE;
  const date = dateFormat(locale, {
    timeZone,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
  return `${date}${locale === "th" ? " " : ", "}${formatTime(d, locale, timeZone)}`;
}

/** Date only, with year: "24 Dec 2026" / "24 ธ.ค. 2026". */
export function formatDate(
  value: DateInput,
  locale: FormatLocale,
  options: { timeZone?: string } = {},
): string {
  const d = toDate(value);
  if (!d) return "—";
  return dateFormat(locale, {
    timeZone: options.timeZone ?? ADMIN_TIME_ZONE,
    day: "numeric",
    month: "short",
    year: "numeric",
  }).format(d);
}

function formatTime(d: Date, locale: FormatLocale, timeZone: string): string {
  return dateFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).format(d);
}

/**
 * Midnight at the start of `now`'s calendar day in `timeZone` (the
 * admin's Bangkok day by default), as a Date. "Orders today" counts from
 * here: the UTC day would put a Thai shop's orders from 00:00 to 06:59
 * on the previous day.
 */
export function startOfDayInZone(
  now: Date,
  timeZone: string = ADMIN_TIME_ZONE,
): Date {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const get = (type: string) =>
    Number(parts.find((p) => p.type === type)?.value ?? 0);
  const wall = Date.UTC(
    get("year"),
    get("month") - 1,
    get("day"),
    get("hour"),
    get("minute"),
    get("second"),
  );
  const offset = wall - Math.floor(now.getTime() / 1000) * 1000;
  return new Date(Date.UTC(get("year"), get("month") - 1, get("day")) - offset);
}

/**
 * "5 minutes ago" / "5 นาทีที่แล้ว", "in 2 hours" / "ในอีก 2 ชั่วโมง":
 * Intl.RelativeTimeFormat in the admin locale, picking the largest unit
 * that fits (seconds up to months).
 */
export function formatRelativeTime(
  value: DateInput,
  locale: FormatLocale,
  now: Date = new Date(),
): string {
  const d = toDate(value);
  if (!d) return "—";
  const diffSec = Math.round((d.getTime() - now.getTime()) / 1000);
  const abs = Math.abs(diffSec);
  const rtf = new Intl.RelativeTimeFormat(locale === "th" ? "th-TH" : "en", {
    numeric: "auto",
    style: "short",
  });
  if (abs < 60) return rtf.format(diffSec, "second");
  const min = Math.round(diffSec / 60);
  if (Math.abs(min) < 60) return rtf.format(min, "minute");
  const hr = Math.round(min / 60);
  if (Math.abs(hr) < 24) return rtf.format(hr, "hour");
  const day = Math.round(hr / 24);
  if (Math.abs(day) < 30) return rtf.format(day, "day");
  return rtf.format(Math.round(day / 30), "month");
}
