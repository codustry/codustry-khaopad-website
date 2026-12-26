import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import { and, desc, eq, gte, lt, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import * as schema from "../content/schema";
import {
  classifySource,
  SOURCE_CHANNELS,
  type ClassifiedSource,
  type SourceChannel,
} from "./sources";

export * from "./sources";

/**
 * Privacy-friendly server-side analytics (v1.8).
 *
 * Per-day counters keyed on `(date, path)` so a busy site bounds its
 * row count. Every visit increments the day's counter via UPSERT so
 * we don't spawn one row per request. **No IP, no UA, no cookie ID
 * stored** — we only bump a number.
 *
 * Tracking is gated on the visitor's `consent.analytics` flag from
 * the v1.7a cookie banner. No consent → no write, no D1 round-trip.
 *
 * Best-effort: a tracking failure must never break a public page
 * render, so every public method swallows errors.
 */

export type ViewKind = "article" | "page" | "blog_index" | "home" | "other";

export interface TrackOptions {
  path: string;
  kind: ViewKind;
  /** Article or page id, when the path is entity-bound. */
  refId?: string | null;
}

/** UTC date stamp in YYYY-MM-DD format. */
function todayUTC(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Strip trailing slash + querystring; bound the path length. */
function normalizePath(p: string): string {
  let s = p;
  const q = s.indexOf("?");
  if (q >= 0) s = s.slice(0, q);
  if (s.length > 1 && s.endsWith("/")) s = s.slice(0, -1);
  if (s.length > 256) s = s.slice(0, 256);
  return s || "/";
}

/**
 * Fire-and-forget bump of the (date, path) counter. Pass through the
 * resolved consent record from `data.consent` — when `analytics` is
 * false we no-op. Returns true when something was written.
 */
export async function trackView(
  db: D1Database,
  opts: TrackOptions,
  consent: { analytics: boolean },
): Promise<boolean> {
  if (!consent.analytics) return false;
  try {
    const date = todayUTC();
    const path = normalizePath(opts.path);
    // SQLite UPSERT: insert with count=1 or bump existing count by 1.
    // ON CONFLICT(date, path) is the composite PK so this is atomic.
    await db
      .prepare(
        `INSERT INTO page_views (date, path, kind, ref_id, count)
         VALUES (?, ?, ?, ?, 1)
         ON CONFLICT(date, path) DO UPDATE SET count = count + 1`,
      )
      .bind(date, path, opts.kind, opts.refId ?? null)
      .run();
    return true;
  } catch {
    return false;
  }
}

/**
 * Fire-and-forget bump of a visitor-source counter (v4.6).
 *
 * Consent-gated identically to `trackView`: `analytics: false`
 * returns `null` having touched nothing — no row, and no D1
 * round-trip at all, not even a prepared statement. That matters
 * because "we wrote it and deleted it later" is not consent.
 *
 * Returns the classification on a successful write so a caller (or a
 * test) can assert what was recorded; null when the gate closed or
 * the write failed. Best-effort: never let analytics 500 a page.
 */
export async function trackVisitorSource(
  db: D1Database,
  opts: {
    path: string;
    referrer: string | null | undefined;
    params: URLSearchParams;
    selfHost: string;
  },
  consent: { analytics: boolean },
): Promise<ClassifiedSource | null> {
  if (!consent.analytics) return null;
  try {
    const c = classifySource(opts);
    const date = todayUTC();
    // Composite PK across the whole dimension tuple, so this is an
    // atomic increment of an existing bucket — never an append.
    await db
      .prepare(
        `INSERT INTO visitor_sources
           (date, channel, source, medium, campaign, path, count)
         VALUES (?, ?, ?, ?, ?, ?, 1)
         ON CONFLICT(date, channel, source, medium, campaign, path)
         DO UPDATE SET count = count + 1`,
      )
      .bind(date, c.channel, c.source, c.medium, c.campaign, c.path)
      .run();
    return c;
  } catch {
    return null;
  }
}

/**
 * Log a search query (v1.8). Always written — search itself is
 * functional, not analytics-gated. Anonymized: term + date only.
 * Best-effort: a write failure should not 500 the search page.
 */
export async function logSearch(
  db: D1Database,
  term: string,
  noResults: boolean,
): Promise<void> {
  const trimmed = term.trim().toLowerCase();
  if (!trimmed || trimmed.length > 200) return;
  try {
    await db
      .prepare(
        `INSERT INTO search_log (id, term, no_results, date, created_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(
        nanoid(),
        trimmed,
        noResults ? 1 : 0,
        todayUTC(),
        new Date().toISOString(),
      )
      .run();
  } catch {
    // ignore — non-critical
  }
}

// ─── Read paths ─────────────────────────────────────────

export interface TopPathRow {
  path: string;
  kind: ViewKind;
  refId: string | null;
  total: number;
}

export interface SearchTermRow {
  term: string;
  hits: number;
  /** Number of hits where the FTS returned 0 results. */
  noResultHits: number;
}

export interface ChannelRow {
  channel: SourceChannel;
  total: number;
}

export interface SourceRow {
  source: string;
  channel: SourceChannel;
  total: number;
}

export interface CampaignRow {
  campaign: string;
  source: string;
  medium: string;
  total: number;
}

export interface LandingPageRow {
  path: string;
  total: number;
}

export interface ChannelSeriesPoint {
  date: string;
  total: number;
  byChannel: Record<SourceChannel, number>;
}

export interface SparklinePoint {
  date: string;
  count: number;
}

/**
 * Wraps the analytics tables behind a typed D1 surface. All reads
 * are scoped to a `since` cutoff (default 30d) so the dashboard can
 * stay snappy.
 */
export class AnalyticsService {
  private db: DrizzleD1Database<typeof schema>;
  private d1: D1Database;

  constructor(d1: D1Database) {
    this.db = drizzle(d1, { schema });
    this.d1 = d1;
  }

  /** Top N paths by count over the last `days`. */
  async topPaths(days = 30, limit = 10): Promise<TopPathRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        path: schema.pageViews.path,
        kind: schema.pageViews.kind,
        refId: schema.pageViews.refId,
        total: sql<number>`SUM(${schema.pageViews.count})`,
      })
      .from(schema.pageViews)
      .where(gte(schema.pageViews.date, since))
      .groupBy(
        schema.pageViews.path,
        schema.pageViews.kind,
        schema.pageViews.refId,
      )
      .orderBy(sql`SUM(${schema.pageViews.count}) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      path: r.path,
      kind: r.kind as ViewKind,
      refId: r.refId,
      total: Number(r.total ?? 0),
    }));
  }

  /** Top N article paths by count. */
  async topArticles(days = 30, limit = 10): Promise<TopPathRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        path: schema.pageViews.path,
        kind: schema.pageViews.kind,
        refId: schema.pageViews.refId,
        total: sql<number>`SUM(${schema.pageViews.count})`,
      })
      .from(schema.pageViews)
      .where(
        and(
          gte(schema.pageViews.date, since),
          eq(schema.pageViews.kind, "article"),
        ),
      )
      .groupBy(
        schema.pageViews.path,
        schema.pageViews.kind,
        schema.pageViews.refId,
      )
      .orderBy(sql`SUM(${schema.pageViews.count}) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      path: r.path,
      kind: r.kind as ViewKind,
      refId: r.refId,
      total: Number(r.total ?? 0),
    }));
  }

  /** Top search terms, ordered by hit count. */
  async topSearchTerms(days = 30, limit = 10): Promise<SearchTermRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        term: schema.searchLog.term,
        hits: sql<number>`COUNT(*)`,
        noResultHits: sql<number>`SUM(CASE WHEN ${schema.searchLog.noResults} THEN 1 ELSE 0 END)`,
      })
      .from(schema.searchLog)
      .where(gte(schema.searchLog.date, since))
      .groupBy(schema.searchLog.term)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      term: r.term,
      hits: Number(r.hits ?? 0),
      noResultHits: Number(r.noResultHits ?? 0),
    }));
  }

  /** Top search terms that returned zero results. */
  async topNoResultTerms(days = 30, limit = 10): Promise<SearchTermRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        term: schema.searchLog.term,
        hits: sql<number>`COUNT(*)`,
      })
      .from(schema.searchLog)
      .where(
        and(
          gte(schema.searchLog.date, since),
          eq(schema.searchLog.noResults, true),
        ),
      )
      .groupBy(schema.searchLog.term)
      .orderBy(sql`COUNT(*) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      term: r.term,
      hits: Number(r.hits ?? 0),
      noResultHits: Number(r.hits ?? 0),
    }));
  }

  /**
   * Per-day series for one path over the last `days`. Returns one
   * point per day in the window, filling 0 for days with no views
   * so the sparkline stays continuous.
   */
  async sparkline(path: string, days = 30): Promise<SparklinePoint[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        date: schema.pageViews.date,
        count: sql<number>`SUM(${schema.pageViews.count})`,
      })
      .from(schema.pageViews)
      .where(
        and(gte(schema.pageViews.date, since), eq(schema.pageViews.path, path)),
      )
      .groupBy(schema.pageViews.date)
      .orderBy(desc(schema.pageViews.date))
      .all();
    const byDate = new Map(rows.map((r) => [r.date, Number(r.count)]));
    const out: SparklinePoint[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = dateMinusDays(i);
      out.push({ date: d, count: byDate.get(d) ?? 0 });
    }
    return out;
  }

  // ── Visitor sources (v4.6) ────────────────────────────
  // Every read is a GROUP BY over the counter table with a date
  // floor. Nothing here can return a per-visit row, because none
  // exists.

  /** Landings per channel over the last `days`, biggest first. */
  async sourcesByChannel(days = 30): Promise<ChannelRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        channel: schema.visitorSources.channel,
        total: sql<number>`SUM(${schema.visitorSources.count})`,
      })
      .from(schema.visitorSources)
      .where(gte(schema.visitorSources.date, since))
      .groupBy(schema.visitorSources.channel)
      .orderBy(sql`SUM(${schema.visitorSources.count}) DESC`)
      .all();
    return rows.map((r) => ({
      channel: r.channel as SourceChannel,
      total: Number(r.total ?? 0),
    }));
  }

  /**
   * Top sources. Internal navigation is excluded — a visitor moving
   * between our own pages is not an acquisition, and leaving it in
   * would swamp every real source on any site with a nav bar.
   */
  async topSources(days = 30, limit = 10): Promise<SourceRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        source: schema.visitorSources.source,
        channel: schema.visitorSources.channel,
        total: sql<number>`SUM(${schema.visitorSources.count})`,
      })
      .from(schema.visitorSources)
      .where(
        and(
          gte(schema.visitorSources.date, since),
          ne(schema.visitorSources.channel, "internal"),
        ),
      )
      .groupBy(schema.visitorSources.source, schema.visitorSources.channel)
      .orderBy(sql`SUM(${schema.visitorSources.count}) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      source: r.source,
      channel: r.channel as SourceChannel,
      total: Number(r.total ?? 0),
    }));
  }

  /** Tagged campaigns only — rows whose campaign is the "none" sentinel are not campaigns. */
  async topCampaigns(days = 30, limit = 10): Promise<CampaignRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        campaign: schema.visitorSources.campaign,
        source: schema.visitorSources.source,
        medium: schema.visitorSources.medium,
        total: sql<number>`SUM(${schema.visitorSources.count})`,
      })
      .from(schema.visitorSources)
      .where(
        and(
          gte(schema.visitorSources.date, since),
          ne(schema.visitorSources.campaign, "none"),
        ),
      )
      .groupBy(
        schema.visitorSources.campaign,
        schema.visitorSources.source,
        schema.visitorSources.medium,
      )
      .orderBy(sql`SUM(${schema.visitorSources.count}) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      campaign: r.campaign,
      source: r.source,
      medium: r.medium,
      total: Number(r.total ?? 0),
    }));
  }

  /** Top landing pages, internal navigation excluded (see topSources). */
  async topLandingPages(days = 30, limit = 10): Promise<LandingPageRow[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        path: schema.visitorSources.path,
        total: sql<number>`SUM(${schema.visitorSources.count})`,
      })
      .from(schema.visitorSources)
      .where(
        and(
          gte(schema.visitorSources.date, since),
          ne(schema.visitorSources.channel, "internal"),
        ),
      )
      .groupBy(schema.visitorSources.path)
      .orderBy(sql`SUM(${schema.visitorSources.count}) DESC`)
      .limit(limit)
      .all();
    return rows.map((r) => ({
      path: r.path,
      total: Number(r.total ?? 0),
    }));
  }

  /**
   * Landings per day split by channel, 0-filled across the whole
   * window so the chart has no gaps on quiet days.
   */
  async channelSeries(days = 30): Promise<ChannelSeriesPoint[]> {
    const since = sinceDate(days - 1);
    const rows = await this.db
      .select({
        date: schema.visitorSources.date,
        channel: schema.visitorSources.channel,
        total: sql<number>`SUM(${schema.visitorSources.count})`,
      })
      .from(schema.visitorSources)
      .where(gte(schema.visitorSources.date, since))
      .groupBy(schema.visitorSources.date, schema.visitorSources.channel)
      .all();

    const byDate = new Map<string, Record<string, number>>();
    for (const r of rows) {
      const bucket = byDate.get(r.date) ?? {};
      bucket[r.channel] = (bucket[r.channel] ?? 0) + Number(r.total ?? 0);
      byDate.set(r.date, bucket);
    }

    const out: ChannelSeriesPoint[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = dateMinusDays(i);
      const bucket = byDate.get(d) ?? {};
      const byChannel = Object.fromEntries(
        SOURCE_CHANNELS.map((c) => [c, bucket[c] ?? 0]),
      ) as Record<SourceChannel, number>;
      const total = SOURCE_CHANNELS.reduce((a, c) => a + byChannel[c], 0);
      out.push({ date: d, total, byChannel });
    }
    return out;
  }

  /** Total views for a single path over the last `days`. */
  async totalViews(path: string, days = 30): Promise<number> {
    const since = sinceDate(days);
    const row = await this.db
      .select({
        total: sql<number>`SUM(${schema.pageViews.count})`,
      })
      .from(schema.pageViews)
      .where(
        and(gte(schema.pageViews.date, since), eq(schema.pageViews.path, path)),
      )
      .get();
    return Number(row?.total ?? 0);
  }

  /**
   * Site-wide views per day for the last `days`, oldest first.
   *
   * Days with no rows are filled with 0 rather than omitted. A sparse
   * series would draw a chart that silently rescales its own x-axis —
   * a fortnight of silence and a fortnight of traffic would produce the
   * same-looking line.
   */
  async dailyViews(days = 30): Promise<SparklinePoint[]> {
    const since = sinceDate(days);
    const rows = await this.db
      .select({
        date: schema.pageViews.date,
        count: sql<number>`SUM(${schema.pageViews.count})`,
      })
      .from(schema.pageViews)
      .where(gte(schema.pageViews.date, since))
      .groupBy(schema.pageViews.date)
      .all();
    const byDate = new Map(rows.map((r) => [r.date, Number(r.count)]));
    const out: SparklinePoint[] = [];
    for (let i = days - 1; i >= 0; i--) {
      const d = dateMinusDays(i);
      out.push({ date: d, count: byDate.get(d) ?? 0 });
    }
    return out;
  }

  /**
   * Total views for the last `days`, and for the `days` before that.
   *
   * The dashboard shows a direction of travel, not a bare total: "964"
   * is trivia, "964, up 18%" is a fact you can act on. Returning both
   * halves lets the caller decide how to render the comparison — and
   * lets it decline to, when the previous period has no data at all.
   */
  async viewsWithPrevious(
    days = 30,
  ): Promise<{ current: number; previous: number | null }> {
    const currentSince = sinceDate(days);
    const previousSince = sinceDate(days * 2);

    const sum = async (from: string, to?: string) => {
      const row = await this.db
        .select({ total: sql<number>`SUM(${schema.pageViews.count})` })
        .from(schema.pageViews)
        .where(
          to
            ? and(
                gte(schema.pageViews.date, from),
                lt(schema.pageViews.date, to),
              )
            : gte(schema.pageViews.date, from),
        )
        .get();
      return Number(row?.total ?? 0);
    };

    const [current, previousRaw] = await Promise.all([
      sum(currentSince),
      sum(previousSince, currentSince),
    ]);

    // `0` for the previous window is ambiguous: a brand-new install and
    // a site that genuinely lost all its traffic both report zero, and
    // a percentage against zero is undefined either way. `null` says
    // "no basis for comparison" so the caller can omit the delta rather
    // than print a meaningless +100%.
    return { current, previous: previousRaw > 0 ? previousRaw : null };
  }
}

function sinceDate(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}

function dateMinusDays(days: number): string {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - days);
  return d.toISOString().slice(0, 10);
}
