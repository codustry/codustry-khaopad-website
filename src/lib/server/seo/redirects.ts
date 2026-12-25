/**
 * URL redirects and the 404 log.
 *
 * Three writers feed the `redirects` table:
 *   - `recordSlugChange()` — called when a product, collection or page
 *     slug is renamed, so the old URL keeps answering with a 301;
 *   - the /admin/redirects form;
 *   - CSV import (`parseRedirectCsv()`).
 *
 * One reader: `redirectsHook` (./redirects-hook.ts) runs
 * `resolveRedirect()` only for a public GET that has already produced a
 * 404. A live page therefore always wins over a stale redirect, and a
 * request that succeeds costs no extra query.
 *
 * Locale handling: a row whose `from_path` has no locale prefix also
 * matches under every supported locale. `/products/old` → `/products/new`
 * answers `/th/products/old` with `/th/products/new`. A row that names a
 * locale (`/th/promo`) matches only that exact path.
 */
import { and, desc, eq, gte, inArray, lt, or, sql } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import { notFoundDaily, redirects } from "$lib/server/content/schema";

export type RedirectSource = "manual" | "auto" | "import";
export type RedirectStatus = 301 | 302;

export const REDIRECT_STATUSES: readonly RedirectStatus[] = [301, 302];

/** Longest path stored in either table; longer requests are not logged. */
export const MAX_PATH_LENGTH = 512;

/** CSV import ceiling per upload (one D1 statement per row). */
export const MAX_IMPORT_ROWS = 2000;

/** 404 rows older than this are pruned when the admin list loads. */
export const NOT_FOUND_RETENTION_DAYS = 90;

/** Paths a redirect may never take over. */
const RESERVED_PREFIXES = ["/admin", "/api", "/_app"];

type Db = DrizzleD1Database<Record<string, unknown>>;

// ─── Pure helpers ─────────────────────────────────────────

function isReserved(path: string): boolean {
  return RESERVED_PREFIXES.some((p) => path === p || path.startsWith(`${p}/`));
}

/**
 * Normalize a "from" path: accepts a path or a full URL, drops the
 * origin, query and fragment, lowercases (slugs are lowercase ASCII, so
 * case never carries meaning), collapses duplicate slashes and strips a
 * trailing slash. Returns null for anything that is not a usable path.
 */
export function normalizeFromPath(input: string): string | null {
  let raw = input.trim();
  if (!raw) return null;
  if (/^https?:\/\//i.test(raw)) {
    try {
      raw = new URL(raw).pathname;
    } catch {
      return null;
    }
  }
  raw = raw.split(/[?#]/)[0];
  if (!raw.startsWith("/")) return null;
  try {
    // Store the decoded form so `/caf%C3%A9` and `/café` are one row.
    raw = decodeURI(raw);
  } catch {
    return null;
  }
  let path = raw.toLowerCase().replace(/\/{2,}/g, "/");
  if (path.length > 1) path = path.replace(/\/+$/, "");
  if (!path || path.length > MAX_PATH_LENGTH) return null;
  if (/[\s<>"]/.test(path)) return null;
  return path;
}

/**
 * Validate a "to" target: a site path (query allowed) or an absolute
 * http(s) URL. Protocol-relative `//host` targets are rejected — they
 * read like paths but leave the site.
 */
export function normalizeTarget(input: string): string | null {
  const raw = input.trim();
  if (!raw || raw.length > MAX_PATH_LENGTH * 2) return null;
  if (/[\s<>"]/.test(raw)) return null;
  if (/^https?:\/\//i.test(raw)) {
    try {
      const u = new URL(raw);
      return u.protocol === "http:" || u.protocol === "https:"
        ? u.toString()
        : null;
    } catch {
      return null;
    }
  }
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  // Same trailing-slash rule as from paths, so `/a/` → `/a`.
  const [path, ...rest] = raw.split(/(?=[?#])/);
  const trimmed = path.length > 1 ? path.replace(/\/+$/, "") : path;
  return (trimmed || "/") + rest.join("");
}

export type RedirectInput = {
  from: string;
  to: string;
  statusCode?: number;
};

export type ValidRedirect = {
  fromPath: string;
  toPath: string;
  statusCode: RedirectStatus;
};

export type RedirectValidationError =
  | "invalid_from"
  | "reserved_from"
  | "invalid_to"
  | "same_path"
  | "invalid_status";

export function validateRedirect(
  input: RedirectInput,
):
  | { ok: true; value: ValidRedirect }
  | { ok: false; error: RedirectValidationError } {
  const fromPath = normalizeFromPath(input.from);
  if (!fromPath || fromPath === "/")
    return { ok: false, error: "invalid_from" };
  if (isReserved(fromPath)) return { ok: false, error: "reserved_from" };
  const toPath = normalizeTarget(input.to);
  if (!toPath) return { ok: false, error: "invalid_to" };
  const toComparable = toPath.startsWith("/")
    ? normalizeFromPath(toPath)
    : null;
  if (toComparable === fromPath) return { ok: false, error: "same_path" };
  const statusCode = input.statusCode ?? 301;
  if (!REDIRECT_STATUSES.includes(statusCode as RedirectStatus)) {
    return { ok: false, error: "invalid_status" };
  }
  return {
    ok: true,
    value: { fromPath, toPath, statusCode: statusCode as RedirectStatus },
  };
}

/**
 * The `from_path` values a request path can match, most specific first,
 * with the locale (if any) that a locale-less match must re-apply.
 */
export function lookupCandidates(
  requestPath: string,
  supportedLocales: readonly string[],
): Array<{ fromPath: string; locale: string | null }> {
  const path = normalizeFromPath(requestPath);
  if (!path) return [];
  const out: Array<{ fromPath: string; locale: string | null }> = [
    { fromPath: path, locale: null },
  ];
  const seg = path.split("/")[1] ?? "";
  if (supportedLocales.includes(seg)) {
    const rest = path.slice(seg.length + 1) || "/";
    if (rest !== "/") out.push({ fromPath: rest, locale: seg });
  }
  return out;
}

/**
 * Build the Location for a matched row. A locale-less match re-applies
 * the request's locale to a site-path target that has none; the
 * request's query string is carried over unless the target sets its own.
 */
export function buildLocation(
  toPath: string,
  locale: string | null,
  search: string,
  supportedLocales: readonly string[],
): string {
  let target = toPath;
  if (locale && target.startsWith("/")) {
    const seg = target.split(/[/?#]/)[1] ?? "";
    if (!supportedLocales.includes(seg)) {
      target = target === "/" ? `/${locale}` : `/${locale}${target}`;
    }
  }
  if (search && search !== "?" && !target.includes("?")) {
    const hash = target.indexOf("#");
    target =
      hash === -1
        ? `${target}${search}`
        : `${target.slice(0, hash)}${search}${target.slice(hash)}`;
  }
  return target;
}

/** Should this 404 be written to the log? Public GETs on real paths only. */
export function shouldLogNotFound(path: string): boolean {
  if (path.length > MAX_PATH_LENGTH) return false;
  if (isReserved(path)) return false;
  // Dev-server internals and dotfiles probes are noise, not lost pages.
  if (path.startsWith("/@") || path.startsWith("/.well-known/")) return false;
  return true;
}

// ─── CSV ──────────────────────────────────────────────────

/** RFC 4180 field quoting, plus a leading `'` on formula-like cells. */
function csvCell(value: string): string {
  const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

export function redirectsToCsv(
  rows: ReadonlyArray<
    Pick<ValidRedirect, "fromPath" | "toPath" | "statusCode">
  >,
): string {
  const lines = ["from,to,status"];
  for (const r of rows) {
    lines.push(
      [csvCell(r.fromPath), csvCell(r.toPath), String(r.statusCode)].join(","),
    );
  }
  return `${lines.join("\r\n")}\r\n`;
}

/** Split CSV text into rows of fields (quoted fields, CRLF or LF). */
export function parseCsvRows(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const src = text.replace(/^\uFEFF/, "");
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          quoted = false;
        }
      } else {
        field += c;
      }
    } else if (c === '"') {
      quoted = true;
    } else if (c === ",") {
      row.push(field);
      field = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && src[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += c;
    }
  }
  if (field !== "" || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ""));
}

export type CsvImportResult = {
  valid: ValidRedirect[];
  errors: Array<{
    line: number;
    error: RedirectValidationError | "too_many_rows";
  }>;
};

/**
 * Parse an uploaded redirect CSV. Columns: from, to, and an optional
 * status (301/302, default 301). A header row is detected and skipped,
 * so both our own export and a "Redirect from,Redirect to" export from
 * another platform import as-is. A later row for the same from path
 * wins.
 */
export function parseRedirectCsv(text: string): CsvImportResult {
  const rows = parseCsvRows(text);
  const errors: CsvImportResult["errors"] = [];
  const byFrom = new Map<string, ValidRedirect>();
  let start = 0;
  if (
    rows[0] &&
    !rows[0][0]?.trim().startsWith("/") &&
    !/^https?:/i.test(rows[0][0]?.trim() ?? "")
  ) {
    start = 1; // header
  }
  for (let i = start; i < rows.length; i++) {
    const line = i + 1;
    if (byFrom.size >= MAX_IMPORT_ROWS) {
      errors.push({ line, error: "too_many_rows" });
      break;
    }
    const [from = "", to = "", status = ""] = rows[i].map((f) =>
      f.trim().replace(/^'(?=[=+\-@])/, ""),
    );
    const statusCode = status ? Number(status) : 301;
    const result = validateRedirect({ from, to, statusCode });
    if (result.ok) byFrom.set(result.value.fromPath, result.value);
    else errors.push({ line, error: result.error });
  }
  return { valid: [...byFrom.values()], errors };
}

// ─── Database ─────────────────────────────────────────────

/**
 * Insert or replace one redirect. A row that pointed at the new from
 * path is left alone (it now chains through this one, and the resolver
 * follows a single hop, so admins see both rows).
 */
export async function upsertRedirect(
  db: Db,
  value: ValidRedirect,
  source: RedirectSource,
): Promise<void> {
  const now = new Date().toISOString();
  await db
    .insert(redirects)
    .values({
      id: nanoid(),
      fromPath: value.fromPath,
      toPath: value.toPath,
      statusCode: value.statusCode,
      source,
      createdAt: now,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: redirects.fromPath,
      set: {
        toPath: value.toPath,
        statusCode: value.statusCode,
        source,
        updatedAt: now,
      },
    });
}

/**
 * Record that `/<base>/<oldSlug>` now lives at `/<base>/<newSlug>`
 * (call AFTER the rename has been committed). Mirrors the article
 * `slug_redirects` rules:
 *
 * - the new path is live again, so a redirect FROM it is dropped
 *   (renaming back a→b→a must not leave a loop);
 * - redirects that pointed at the old path are re-pointed, so chains
 *   collapse (a→b, then b→c gives a→c and b→c);
 * - the old→new row is upserted.
 *
 * `base` is the locale-less route prefix: "/products", "/collections",
 * or "" for pages (served at /{locale}/{slug}).
 */
export async function recordSlugChange(
  db: Db,
  base: "/products" | "/collections" | "",
  oldSlug: string,
  newSlug: string,
): Promise<void> {
  if (!oldSlug || !newSlug || oldSlug === newSlug) return;
  const fromPath = `${base}/${oldSlug}`;
  const toPath = `${base}/${newSlug}`;
  const now = new Date().toISOString();
  await db.delete(redirects).where(eq(redirects.fromPath, toPath));
  await db
    .update(redirects)
    .set({ toPath, updatedAt: now })
    .where(eq(redirects.toPath, fromPath));
  await upsertRedirect(db, { fromPath, toPath, statusCode: 301 }, "auto");
}

export type ResolvedRedirect = {
  id: string;
  location: string;
  statusCode: RedirectStatus;
};

/** Find the redirect for a 404ing request path, or null. */
export async function resolveRedirect(
  db: Db,
  requestPath: string,
  search: string,
  supportedLocales: readonly string[],
): Promise<ResolvedRedirect | null> {
  const candidates = lookupCandidates(requestPath, supportedLocales);
  if (candidates.length === 0) return null;
  const rows = await db
    .select({
      id: redirects.id,
      fromPath: redirects.fromPath,
      toPath: redirects.toPath,
      statusCode: redirects.statusCode,
    })
    .from(redirects)
    .where(
      inArray(
        redirects.fromPath,
        candidates.map((c) => c.fromPath),
      ),
    )
    .all();
  for (const c of candidates) {
    const row = rows.find((r) => r.fromPath === c.fromPath);
    if (!row) continue;
    const location = buildLocation(
      row.toPath,
      c.locale,
      search,
      supportedLocales,
    );
    // Never answer a path with a redirect to itself.
    if (
      location.startsWith("/") &&
      normalizeFromPath(location) === normalizeFromPath(requestPath)
    ) {
      continue;
    }
    return {
      id: row.id,
      location,
      statusCode: row.statusCode === 302 ? 302 : 301,
    };
  }
  return null;
}

export async function recordRedirectHit(db: Db, id: string): Promise<void> {
  await db
    .update(redirects)
    .set({
      hits: sql`${redirects.hits} + 1`,
      lastHitAt: new Date().toISOString(),
    })
    .where(eq(redirects.id, id));
}

/** Count one 404 for `path` today (UTC). One upsert, no read. */
export async function recordNotFound(
  db: Db,
  path: string,
  now: Date = new Date(),
): Promise<void> {
  const day = now.toISOString().slice(0, 10);
  await db
    .insert(notFoundDaily)
    .values({ day, path, hits: 1 })
    .onConflictDoUpdate({
      target: [notFoundDaily.day, notFoundDaily.path],
      set: { hits: sql`${notFoundDaily.hits} + 1` },
    });
}

export type RedirectListItem = {
  id: string;
  fromPath: string;
  toPath: string;
  statusCode: number;
  source: RedirectSource;
  hits: number;
  lastHitAt: string | null;
  updatedAt: string;
};

export async function listRedirects(
  db: Db,
  opts: { q?: string; limit?: number; offset?: number } = {},
): Promise<{ rows: RedirectListItem[]; total: number }> {
  const q = opts.q?.trim().toLowerCase();
  const pattern = q ? `%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%` : null;
  const where = pattern
    ? or(
        sql`${redirects.fromPath} LIKE ${pattern} ESCAPE '\\'`,
        sql`lower(${redirects.toPath}) LIKE ${pattern} ESCAPE '\\'`,
      )
    : undefined;
  const [rows, count] = await Promise.all([
    db
      .select({
        id: redirects.id,
        fromPath: redirects.fromPath,
        toPath: redirects.toPath,
        statusCode: redirects.statusCode,
        source: redirects.source,
        hits: redirects.hits,
        lastHitAt: redirects.lastHitAt,
        updatedAt: redirects.updatedAt,
      })
      .from(redirects)
      .where(where)
      .orderBy(desc(redirects.updatedAt), redirects.fromPath)
      .limit(opts.limit ?? 100)
      .offset(opts.offset ?? 0)
      .all(),
    db
      .select({ n: sql<number>`count(*)` })
      .from(redirects)
      .where(where)
      .get(),
  ]);
  return { rows, total: Number(count?.n ?? 0) };
}

export async function allRedirects(db: Db): Promise<ValidRedirect[]> {
  const rows = await db
    .select({
      fromPath: redirects.fromPath,
      toPath: redirects.toPath,
      statusCode: redirects.statusCode,
    })
    .from(redirects)
    .orderBy(redirects.fromPath)
    .all();
  return rows.map((r) => ({
    ...r,
    statusCode: r.statusCode === 302 ? 302 : 301,
  }));
}

export async function deleteRedirect(db: Db, id: string): Promise<void> {
  await db.delete(redirects).where(eq(redirects.id, id));
}

export type NotFoundItem = {
  path: string;
  hits: number;
  lastSeen: string;
};

/**
 * Most-hit 404 paths over the last `days` days that no redirect covers
 * yet. Prunes rows past the retention window first.
 */
export async function listNotFound(
  db: Db,
  opts: {
    days?: number;
    limit?: number;
    now?: Date;
    supportedLocales?: readonly string[];
  } = {},
): Promise<NotFoundItem[]> {
  const now = opts.now ?? new Date();
  const dayStr = (d: number) =>
    new Date(now.getTime() - d * 86_400_000).toISOString().slice(0, 10);
  await db
    .delete(notFoundDaily)
    .where(lt(notFoundDaily.day, dayStr(NOT_FOUND_RETENTION_DAYS)));
  const rows = await db
    .select({
      path: notFoundDaily.path,
      hits: sql<number>`sum(${notFoundDaily.hits})`,
      lastSeen: sql<string>`max(${notFoundDaily.day})`,
    })
    .from(notFoundDaily)
    .where(
      and(
        gte(notFoundDaily.day, dayStr(opts.days ?? 30)),
        sql`${notFoundDaily.path} NOT IN (SELECT ${redirects.fromPath} FROM ${redirects})`,
      ),
    )
    .groupBy(notFoundDaily.path)
    .orderBy(sql`sum(${notFoundDaily.hits}) DESC`, notFoundDaily.path)
    .limit(opts.limit ?? 100)
    .all();
  // The NOT IN above only drops exact matches. A locale-less row
  // (`/old` → `/new`) also covers `/th/old`, so drop those too.
  const locales = opts.supportedLocales ?? [];
  const localeless = rows.flatMap((r) =>
    lookupCandidates(r.path, locales)
      .slice(1)
      .map((c) => c.fromPath),
  );
  const covered = new Set<string>();
  for (let i = 0; i < localeless.length; i += 90) {
    const chunk = localeless.slice(i, i + 90);
    const hits = await db
      .select({ fromPath: redirects.fromPath })
      .from(redirects)
      .where(inArray(redirects.fromPath, chunk))
      .all();
    for (const h of hits) covered.add(h.fromPath);
  }
  return rows
    .filter(
      (r) =>
        !lookupCandidates(r.path, locales)
          .slice(1)
          .some((c) => covered.has(c.fromPath)),
    )
    .map((r) => ({ ...r, hits: Number(r.hits) }));
}

/** Forget a 404 path entirely (the "dismiss" action). */
export async function dismissNotFound(db: Db, path: string): Promise<void> {
  await db.delete(notFoundDaily).where(eq(notFoundDaily.path, path));
}
