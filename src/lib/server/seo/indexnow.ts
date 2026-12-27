/**
 * IndexNow (https://www.indexnow.org) — tell Bing, Yandex, Seznam, Naver
 * and other participating engines which URLs changed, instead of waiting
 * for a recrawl. Bing's index also feeds Copilot and other AI search.
 *
 * Opt-in: nothing happens unless `INDEXNOW_KEY` is set. The key is not a
 * secret (engines fetch it from `/indexnow-key.txt` to verify the site
 * owns it), so it can live in wrangler.toml [vars].
 *
 * Submission is a sweep, not a per-save call: `/api/seo/cron/indexnow`
 * submits every live article, page, product and collection whose
 * `updated_at` moved since the previous run. That one path covers every
 * writer — the admin, the admin API, MCP tools, imports and scheduled
 * publishing — without each of them remembering to ping.
 */
import { changedPaths } from "$lib/server/sitemap/data";

export const INDEXNOW_ENDPOINT = "https://api.indexnow.org/indexnow";
/** IndexNow accepts up to 10,000 URLs per POST. */
export const INDEXNOW_MAX_URLS = 10_000;
/** Settings row holding the sweep cursor. */
export const INDEXNOW_CURSOR_KEY = "seo.indexnow";
/** First run (no cursor yet) looks back this far. */
const FIRST_RUN_LOOKBACK_MS = 24 * 60 * 60 * 1000;

/** IndexNow keys: 8–128 characters of a-z, A-Z, 0-9 and dashes. */
export function isValidIndexNowKey(
  key: string | undefined | null,
): key is string {
  return typeof key === "string" && /^[a-zA-Z0-9-]{8,128}$/.test(key);
}

export type IndexNowPayload = {
  host: string;
  key: string;
  keyLocation: string;
  urlList: string[];
};

export function buildIndexNowPayload(
  origin: string,
  key: string,
  paths: readonly string[],
): IndexNowPayload {
  const host = new URL(origin).host;
  return {
    host,
    key,
    keyLocation: `${origin}/indexnow-key.txt`,
    urlList: [...new Set(paths)]
      .slice(0, INDEXNOW_MAX_URLS)
      .map((p) => `${origin}${p}`),
  };
}

export type SweepResult = {
  submitted: number;
  status: number | null;
  since: string;
  skipped?: "no_key" | "nothing_changed";
};

async function readCursor(d1: D1Database): Promise<string | null> {
  const row = await d1
    .prepare(`SELECT value FROM site_settings WHERE key = ?`)
    .bind(INDEXNOW_CURSOR_KEY)
    .first<{ value: string }>();
  if (!row) return null;
  try {
    const parsed = JSON.parse(row.value) as { lastRunAt?: unknown };
    return typeof parsed.lastRunAt === "string" ? parsed.lastRunAt : null;
  } catch {
    return null;
  }
}

async function writeCursor(d1: D1Database, lastRunAt: string): Promise<void> {
  await d1
    .prepare(
      `INSERT INTO site_settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .bind(INDEXNOW_CURSOR_KEY, JSON.stringify({ lastRunAt }), lastRunAt)
    .run();
}

/**
 * Submit everything changed since the last sweep. The cursor only moves
 * forward after IndexNow accepted the batch (2xx), so a failed POST is
 * retried by the next run.
 */
export async function runIndexNowSweep(opts: {
  d1: D1Database;
  origin: string;
  key: string | undefined;
  locales: readonly string[];
  /** Submit product and collection URLs (default true); false while the shop plugin is off. */
  shop?: boolean;
  fetchImpl?: typeof fetch;
  now?: Date;
}): Promise<SweepResult> {
  const now = opts.now ?? new Date();
  const nowIso = now.toISOString();
  const since =
    (await readCursor(opts.d1)) ??
    new Date(now.getTime() - FIRST_RUN_LOOKBACK_MS).toISOString();
  if (!isValidIndexNowKey(opts.key)) {
    return { submitted: 0, status: null, since, skipped: "no_key" };
  }
  const paths = await changedPaths(opts.d1, {
    since,
    now: nowIso,
    locales: opts.locales,
    limit: INDEXNOW_MAX_URLS,
    shop: opts.shop,
  });
  if (paths.length === 0) {
    await writeCursor(opts.d1, nowIso);
    return { submitted: 0, status: null, since, skipped: "nothing_changed" };
  }
  const payload = buildIndexNowPayload(opts.origin, opts.key, paths);
  const res = await (opts.fetchImpl ?? fetch)(INDEXNOW_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json; charset=utf-8" },
    body: JSON.stringify(payload),
  });
  // 200 OK and 202 Accepted (key validation pending) both count.
  if (res.ok) await writeCursor(opts.d1, nowIso);
  return { submitted: payload.urlList.length, status: res.status, since };
}
