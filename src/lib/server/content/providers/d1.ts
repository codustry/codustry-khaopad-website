import { drizzle, type DrizzleD1Database } from "drizzle-orm/d1";
import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNull,
  lte,
  or,
  sql,
} from "drizzle-orm";
import { nanoid } from "nanoid";
import { generateSlugFromTitle, slugify } from "$lib/utils";
import { safeNavUrl } from "$lib/safe-url";
import { QueryCache } from "../query/cache";
import * as schema from "../schema";
import { recordSlugChange } from "$lib/server/seo/redirects";

/** D1 binds at most 100 parameters per statement. See `loadChunked`. */
const D1_MAX_BIND_PARAMS = 100;

/** Escape LIKE wildcards so user input matches literally (`ESCAPE '\\'`). */
export function escapeLike(input: string): string {
  return input.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * HTML-escape plain text. FTS5 `snippet()` output is rendered as HTML
 * (it carries <mark>); the LIKE fallback's plain substring must be
 * escaped to be safe in the same slot.
 */
function escapeHtmlText(input: string): string {
  return input
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
import type {
  ContentProvider,
  ArticleRecord,
  ArticleCreateInput,
  ArticleUpdateInput,
  ArticleFilter,
  ArticleVersionRecord,
  PaginatedResult,
  CategoryRecord,
  TagRecord,
  SearchHit,
  SearchOptions,
  SiteSettings,
  Locale,
  ApiKeyRecord,
  ApiKeyCreateInput,
  ApiKeyCreateResult,
  ApiKeyScope,
  CommentRecord,
  CommentCreateInput,
  CommentFilter,
  CommentStatus,
  ContentBlockRecord,
  FormRecord,
  FormField,
  FormSubmissionRecord,
  FormSubmissionStatus,
  SubscriberRecord,
  SubscriberFilter,
  SubscriberSource,
  PageRecord,
  PageCreateInput,
  PageUpdateInput,
  PageFilter,
  PageLocalizedContent,
  NavigationMenuRecord,
  NavigationItemRecord,
  NavigationItemCreateInput,
  NavigationItemUpdateInput,
  WebhookRecord,
  WebhookCreateInput,
  WebhookUpdateInput,
  WebhookEvent,
  WebhookDeliveryRecord,
  WebhookDeliveryStatus,
  RateLimitWindow,
} from "../types";

/** Rows changed by a D1 `run()` (0 when the result has no meta). */
function changedRows(res: unknown): number {
  const meta = (res as { meta?: { changes?: number } } | null)?.meta;
  return typeof meta?.changes === "number" ? meta.changes : 0;
}

export class D1ContentProvider implements ContentProvider {
  private db: DrizzleD1Database<typeof schema>;
  /**
   * Populate-payload cache (Phase 1, #68 §D). Optional: when no KV
   * binding is available (tests, local dev without bindings) the
   * provider works exactly as before and every read goes to D1.
   */
  private cache: QueryCache | null;
  /**
   * Workers tears the isolate down once the response is returned, which
   * can cancel a still-pending KV write. `waitUntil` keeps the
   * invalidation alive past the response — without it a write can
   * return 200 while its cache-invalidation never lands, pinning stale
   * content for the full TTL.
   */
  private waitUntil: ((p: Promise<unknown>) => void) | null;

  constructor(
    d1: D1Database,
    kv?: KVNamespace,
    waitUntil?: (p: Promise<unknown>) => void,
  ) {
    this.db = drizzle(d1, { schema });
    this.cache = kv ? new QueryCache(kv) : null;
    this.waitUntil = waitUntil ?? null;
  }

  /**
   * Drop cached populate payloads that read these collections.
   *
   * Invalidation lives here, in the provider, rather than in each
   * admin route: this is the one chokepoint every write already passes
   * through, so a new write path can't forget to call it.
   *
   * Non-blocking but not abandoned — handed to `waitUntil` where it's
   * available so it survives the response. A failed invalidation must
   * never fail the write; the per-key TTL bounds the damage.
   */
  private invalidate(...collections: string[]): void {
    if (!this.cache) return;
    const pending = this.cache.invalidateMany(collections);
    if (this.waitUntil) this.waitUntil(pending);
    else void pending;
  }

  /**
   * Run an `inArray` load in chunks that respect D1's 100-bound-
   * parameter ceiling.
   *
   * Batching these loads is what makes them fast (see `hydrateArticles`),
   * but it's also what introduces the limit: the per-row versions bound
   * exactly one id and could never hit it. `listCategories`/`listTags`
   * are the sharp edge — they bind every row in the table, so without
   * chunking the public site starts 500ing once a site has ~100 tags.
   *
   * Sequential by design: D1 counts each statement against the
   * per-invocation query budget, so fanning chunks out in parallel
   * trades one limit for another.
   */
  private async loadChunked<T>(
    ids: string[],
    load: (chunk: string[]) => Promise<T[]>,
  ): Promise<T[]> {
    if (ids.length === 0) return [];
    if (ids.length <= D1_MAX_BIND_PARAMS) return load(ids);
    const out: T[] = [];
    for (let i = 0; i < ids.length; i += D1_MAX_BIND_PARAMS) {
      out.push(...(await load(ids.slice(i, i + D1_MAX_BIND_PARAMS))));
    }
    return out;
  }

  // ─── Articles ──────────────────────────────────────────

  async getArticle(id: string): Promise<ArticleRecord | null> {
    const article = await this.db
      .select()
      .from(schema.articles)
      .where(eq(schema.articles.id, id))
      .get();

    if (!article) return null;
    return this.hydrateArticle(article);
  }

  async getArticleBySlug(slug: string): Promise<ArticleRecord | null> {
    const article = await this.db
      .select()
      .from(schema.articles)
      .where(eq(schema.articles.slug, slug))
      .get();

    if (!article) return null;
    return this.hydrateArticle(article);
  }

  async listArticles(
    filter: ArticleFilter = {},
  ): Promise<PaginatedResult<ArticleRecord>> {
    const {
      status,
      categoryId,
      tagId,
      authorId,
      search,
      locale,
      page = 1,
      limit = 20,
      onlyPublished = false,
    } = filter;
    const offset = (page - 1) * limit;

    const conditions = [];
    if (status) conditions.push(eq(schema.articles.status, status));
    if (categoryId) conditions.push(eq(schema.articles.categoryId, categoryId));
    if (authorId) conditions.push(eq(schema.articles.authorId, authorId));
    // Scheduled-publishing guard: hide articles whose publishedAt is in
    // the future. Articles with no publishedAt slip through (treated as
    // "publish immediately when status is 'published'"). Public callers
    // pass onlyPublished:true; CMS callers leave it false so editors can
    // see what's queued up.
    if (onlyPublished) {
      const nowIso = new Date().toISOString();
      conditions.push(
        or(
          isNull(schema.articles.publishedAt),
          lte(schema.articles.publishedAt, nowIso),
        )!,
      );
    }

    // Locale filter: only articles that actually HAVE a localization in
    // this locale.
    //
    // `ArticleFilter.locale` was declared and passed by five callers —
    // the blog index, RSS feed, sitemap, public API and newsletter digest
    // — but never read here, so it was silently dropped. TypeScript
    // cannot catch that: an unread property is legal.
    //
    // The visible symptom was sitemap-th.xml advertising every published
    // article, including ones with no Thai translation. Google's rule is
    // that "localized versions are only considered duplicates if the main
    // content of the page remains untranslated" — which is exactly what a
    // Thai URL falling back to English body copy is.
    //
    // Expressed with inArray over a subquery rather than a join so the
    // shape of the outer query (and its pagination) stays unchanged.
    if (locale) {
      conditions.push(
        inArray(
          schema.articles.id,
          this.db
            .select({ id: schema.articleLocalizations.articleId })
            .from(schema.articleLocalizations)
            .where(eq(schema.articleLocalizations.locale, locale)),
        ),
      );
    }

    // Tag and title-search filters are SQL subqueries, not materialised id
    // lists: binding one parameter per matching id broke past D1's
    // 100-bound-parameter ceiling (a tag on 100+ articles, or a common
    // search term on a larger site, 500'd the list).
    if (tagId) {
      conditions.push(
        inArray(
          schema.articles.id,
          this.db
            .select({ id: schema.articleTags.articleId })
            .from(schema.articleTags)
            .where(eq(schema.articleTags.tagId, tagId)),
        ),
      );
    }

    // Search in localization titles. `%`, `_` and `\` in the query are
    // matched literally (ESCAPE '\'), so `q=%` no longer matches everything.
    if (search) {
      const pattern = `%${escapeLike(search)}%`;
      conditions.push(
        inArray(
          schema.articles.id,
          this.db
            .select({ id: schema.articleLocalizations.articleId })
            .from(schema.articleLocalizations)
            .where(
              sql`${schema.articleLocalizations.title} LIKE ${pattern} ESCAPE '\\'`,
            ),
        ),
      );
    }

    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [articles, countResult] = await Promise.all([
      this.db
        .select()
        .from(schema.articles)
        .where(where)
        .orderBy(desc(schema.articles.createdAt))
        .limit(limit)
        .offset(offset)
        .all(),
      this.db
        .select({ count: sql<number>`count(*)` })
        .from(schema.articles)
        .where(where)
        .get(),
    ]);

    // Batched hydration — was `articles.map(a => this.hydrateArticle(a))`,
    // which fired 2 queries per row (localizations + tags), making a
    // 20-item list 1 + 40 queries (#68 §1.4). Now 2 queries total,
    // flat in the number of rows.
    const items = await this.hydrateArticles(articles);

    return {
      items,
      total: countResult?.count ?? 0,
      page,
      limit,
    };
  }

  /**
   * Hydrate many articles with a fixed number of queries.
   *
   * Collects every article id up front and issues ONE localizations
   * query and ONE tags query for the whole page, then stitches in
   * memory. Same output as calling `hydrateArticle` per row — this is
   * purely a query-count fix, not a behaviour change.
   *
   * Kept here (rather than routed through the new QueryEngine) so the
   * fix applies to every existing caller of `listArticles` without any
   * of them changing. The engine is the forward path; this is the
   * back-compatible one.
   */
  private async hydrateArticles(
    articles: (typeof schema.articles.$inferSelect)[],
  ): Promise<ArticleRecord[]> {
    if (articles.length === 0) return [];
    const ids = articles.map((a) => a.id);

    const [localizations, tagRows] = await Promise.all([
      this.loadChunked(ids, (chunk) =>
        this.db
          .select()
          .from(schema.articleLocalizations)
          .where(inArray(schema.articleLocalizations.articleId, chunk))
          .all(),
      ),
      this.loadChunked(ids, (chunk) =>
        this.db
          .select()
          .from(schema.articleTags)
          .where(inArray(schema.articleTags.articleId, chunk))
          .all(),
      ),
    ]);

    const locsByArticle = new Map<string, ArticleRecord["localizations"]>();
    for (const loc of localizations) {
      const bucket = locsByArticle.get(loc.articleId) ?? {};
      bucket[loc.locale as Locale] = {
        title: loc.title,
        excerpt: loc.excerpt ?? "",
        body: loc.body,
        seoTitle: loc.seoTitle ?? undefined,
        seoDescription: loc.seoDescription ?? undefined,
      };
      locsByArticle.set(loc.articleId, bucket);
    }

    const tagsByArticle = new Map<string, string[]>();
    for (const row of tagRows) {
      const list = tagsByArticle.get(row.articleId) ?? [];
      list.push(row.tagId);
      tagsByArticle.set(row.articleId, list);
    }

    return articles.map((article) => ({
      id: article.id,
      slug: article.slug,
      coverMediaId: article.coverMediaId,
      categoryId: article.categoryId,
      status: article.status as ArticleRecord["status"],
      authorId: article.authorId,
      publishedAt: article.publishedAt,
      commentsMode: article.commentsMode as ArticleRecord["commentsMode"],
      createdAt: article.createdAt,
      updatedAt: article.updatedAt,
      tagIds: tagsByArticle.get(article.id) ?? [],
      localizations: locsByArticle.get(article.id) ?? {},
    }));
  }

  /**
   * FTS5-backed full-text search.
   *
   * The query string passes straight through to FTS5's `MATCH` operator
   * (so `"khao pad"` is a phrase, `khao*` is a prefix, `khao OR rice`
   * is a boolean), with one safety pass: bare strings get wrapped in
   * double quotes so unbalanced punctuation doesn't crash the query
   * parser. Power users can opt into the raw syntax by including a
   * double quote, parenthesis, or asterisk.
   *
   * Raw syntax comes straight from public `?q=` input, so it is often
   * not valid FTS5 (`"unbalanced`, `foo AND`, `NEAR(`). When MATCH
   * rejects it the search is retried with every term quoted
   * ({@link quoteFtsTerms}), and if that also fails the result is
   * empty — a malformed query is a "no results" page, never a 500.
   *
   * The visibility filters (locale / onlyPublished / onlyPublishedStatus)
   * apply via a JOIN against `articles` so we don't leak draft/scheduled
   * content via search results.
   */
  async searchArticles(
    query: string,
    opts: SearchOptions = {},
  ): Promise<SearchHit[]> {
    const trimmed = query.trim();
    if (!trimmed) return [];
    const codepoints = (s: string) => [...s].length;
    // Heuristic: if the user typed something that looks like an FTS5
    // expression (quotes, parens, asterisk, AND/OR), pass it through;
    // otherwise wrap as a phrase to defang punctuation.
    const looksAdvanced = /["()*]|\b(AND|OR|NOT|NEAR)\b/.test(trimmed);
    if (looksAdvanced) {
      // Raw syntax is the user's own expression: synonyms are not mixed
      // into it. Below the trigram window it is a literal title scan.
      if (codepoints(trimmed) < 3) return this.runSearch(null, [trimmed], opts);
      try {
        return await this.runSearch(trimmed, [], opts);
      } catch {
        const fallback = quoteFtsTerms(trimmed);
        if (!fallback) return [];
        try {
          return await this.runSearch(fallback, [], opts);
        } catch {
          return [];
        }
      }
    }

    // Plain query plus any synonym phrasings. 3+ characters go to the
    // trigram MATCH as OR'd phrases; shorter ones to the title LIKE scan.
    const phrases: string[] = [];
    const seen = new Set<string>();
    for (const raw of [trimmed, ...(opts.expansions ?? [])]) {
      const p = raw.trim();
      const key = p.toLowerCase();
      if (!p || seen.has(key)) continue;
      seen.add(key);
      phrases.push(p);
    }
    const long = phrases.filter((p) => codepoints(p) >= 3);
    const short = phrases.filter((p) => codepoints(p) < 3);
    const ftsQuery = long.length
      ? long.map((p) => `"${p.replace(/"/g, '""')}"`).join(" OR ")
      : null;
    return this.runSearch(ftsQuery, short, opts);
  }

  /**
   * Run one article search: `ftsQuery` (when set) against articles_fts,
   * then `likeTerms` (when any) as a LIKE scan of titles. FTS hits keep
   * their rank order and come first; LIKE-only hits follow, de-duplicated
   * by (article, locale), up to the limit.
   */
  private async runSearch(
    ftsQuery: string | null,
    likeTerms: string[],
    opts: SearchOptions,
  ): Promise<SearchHit[]> {
    const limit = Math.max(1, Math.min(opts.limit ?? 20, 100));
    const localeFilter = {
      fts: opts.locale ? sql`AND fts.locale = ${opts.locale}` : sql``,
      sqlLike: opts.locale ? sql`AND l.locale = ${opts.locale}` : sql``,
    };
    const statusFilter = opts.onlyPublishedStatus
      ? sql`AND a.status = 'published'`
      : sql``;
    const scheduleFilter = opts.onlyPublished
      ? sql`AND (a.published_at IS NULL OR a.published_at <= ${new Date().toISOString()})`
      : sql``;

    // Drizzle doesn't model FTS5 virtual tables; the query is hand-
    // rolled with sql`` template tags. Returns the raw array; the
    // `unknown[]` cast is the standard escape hatch for D1 raw rows.
    type Row = {
      article_id: string;
      locale: string;
      title: string;
      snippet: string;
    };
    const hits: SearchHit[] = [];

    // articles_fts uses the trigram tokenizer (migration 0041) so Thai,
    // which has no spaces between words, matches by substring. A MATCH
    // needs at least 3 characters; shorter phrasings use the LIKE scan.
    if (ftsQuery) {
      const rows = (await this.db.all(sql`
          SELECT
            fts.article_id,
            fts.locale,
            fts.title,
            snippet(articles_fts, 2, '<mark>', '</mark>', '…', 24) AS snippet
          FROM articles_fts AS fts
          JOIN articles AS a ON a.id = fts.article_id
          WHERE articles_fts MATCH ${ftsQuery}
          ${localeFilter.fts}
          ${statusFilter}
          ${scheduleFilter}
          ORDER BY rank
          LIMIT ${limit}
        `)) as unknown as Row[];
      for (const r of rows) {
        hits.push({
          articleId: r.article_id,
          locale: r.locale,
          title: r.title,
          snippet: r.snippet,
        });
      }
    }

    if (likeTerms.length > 0 && hits.length < limit) {
      // Title-only LIKE scan with % and _ escaped.
      const titleMatch = sql.join(
        likeTerms.map(
          (t) => sql`l.title LIKE ${`%${escapeLike(t)}%`} ESCAPE '\\'`,
        ),
        sql` OR `,
      );
      const rows = (await this.db.all(sql`
          SELECT
            l.article_id,
            l.locale,
            l.title,
            substr(COALESCE(NULLIF(l.excerpt, ''), l.body), 1, 160) AS snippet
          FROM article_localizations AS l
          JOIN articles AS a ON a.id = l.article_id
          WHERE (${titleMatch})
          ${localeFilter.sqlLike}
          ${statusFilter}
          ${scheduleFilter}
          ORDER BY a.published_at DESC
          LIMIT ${limit}
        `)) as unknown as Row[];
      const have = new Set(hits.map((h) => `${h.articleId}:${h.locale}`));
      for (const r of rows) {
        if (hits.length >= limit) break;
        if (have.has(`${r.article_id}:${r.locale}`)) continue;
        hits.push({
          articleId: r.article_id,
          locale: r.locale,
          title: r.title,
          snippet: escapeHtmlText(r.snippet ?? ""),
        });
      }
    }

    return hits;
  }

  /**
   * Snapshot a localization into article_versions. Computes the next
   * monotonic version number per (articleId, locale).
   *
   * Best-effort: a failed snapshot must not break the primary
   * write the user actually cares about. Wrapped in try/catch and
   * swallowed.
   */
  private async snapshotVersion(args: {
    articleId: string;
    locale: Locale;
    title: string;
    excerpt: string | null;
    body: string;
    seoTitle?: string | null;
    seoDescription?: string | null;
    actorId?: string | null;
  }): Promise<void> {
    try {
      const last = await this.db
        .select({ version: schema.articleVersions.version })
        .from(schema.articleVersions)
        .where(
          and(
            eq(schema.articleVersions.articleId, args.articleId),
            eq(schema.articleVersions.locale, args.locale),
          ),
        )
        .orderBy(desc(schema.articleVersions.version))
        .limit(1)
        .get();
      const next = (last?.version ?? 0) + 1;

      await this.db.insert(schema.articleVersions).values({
        id: nanoid(),
        articleId: args.articleId,
        locale: args.locale,
        version: next,
        title: args.title,
        excerpt: args.excerpt,
        body: args.body,
        seoTitle: args.seoTitle ?? null,
        seoDescription: args.seoDescription ?? null,
        createdBy: args.actorId ?? null,
      });
    } catch {
      // Versioning is best-effort. Skipping a snapshot is acceptable;
      // breaking the save isn't.
    }
  }

  async listArticleVersions(
    articleId: string,
  ): Promise<ArticleVersionRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.articleVersions)
      .where(eq(schema.articleVersions.articleId, articleId))
      .orderBy(desc(schema.articleVersions.createdAt))
      .all();
    return rows as ArticleVersionRecord[];
  }

  async getArticleVersion(
    versionId: string,
  ): Promise<ArticleVersionRecord | null> {
    const row = await this.db
      .select()
      .from(schema.articleVersions)
      .where(eq(schema.articleVersions.id, versionId))
      .get();
    return (row as ArticleVersionRecord | undefined) ?? null;
  }

  async createArticle(data: ArticleCreateInput): Promise<ArticleRecord> {
    const id = nanoid();
    const now = new Date().toISOString();

    // Slug is always English-only and shared across all locales.
    // If the caller didn't supply one, derive it from the English title.
    const englishTitle = data.localizations.en?.title;
    if (!englishTitle) {
      throw new Error(
        "localizations.en.title is required (slug is derived from it).",
      );
    }
    const slug = data.slug
      ? slugify(data.slug)
      : generateSlugFromTitle(englishTitle);
    if (!slug) {
      throw new Error("Slug must contain at least one ASCII letter or digit.");
    }

    await this.db.insert(schema.articles).values({
      id,
      slug,
      coverMediaId: data.coverMediaId ?? null,
      categoryId: data.categoryId ?? null,
      authorId: data.authorId,
      status: data.status ?? "draft",
      publishedAt: data.publishedAt ?? null,
      commentsMode: data.commentsMode ?? "inherit",
      createdAt: now,
      updatedAt: now,
    });

    // Insert localizations + snapshot v1 of each.
    for (const [locale, content] of Object.entries(data.localizations)) {
      if (!content) continue;
      await this.db.insert(schema.articleLocalizations).values({
        id: nanoid(),
        articleId: id,
        locale: locale as Locale,
        title: content.title,
        excerpt: content.excerpt ?? "",
        body: content.body,
        seoTitle: content.seoTitle,
        seoDescription: content.seoDescription,
      });
      await this.snapshotVersion({
        articleId: id,
        locale: locale as Locale,
        title: content.title,
        excerpt: content.excerpt ?? null,
        body: content.body,
        seoTitle: content.seoTitle ?? null,
        seoDescription: content.seoDescription ?? null,
        actorId: data.actorId ?? data.authorId,
      });
    }

    // Insert tags
    if (data.tagIds?.length) {
      for (const tagId of data.tagIds) {
        await this.db
          .insert(schema.articleTags)
          .values({ articleId: id, tagId });
      }
    }

    this.invalidate("articles");

    return (await this.getArticle(id))!;
  }

  /**
   * Record that `oldSlug` now lives at `newSlug` (called after the rename
   * has been committed).
   *
   * - The new slug is live again, so any redirect FROM it is dropped —
   *   otherwise renaming back (a→b→a) left `a→a`, a 301 loop.
   * - Redirects that pointed at the old slug are re-pointed so chains
   *   collapse (a→b, then b→c gives a→c and b→c).
   * - The old→new row is upserted: a previous redirect from the same old
   *   slug (possibly for another article) is replaced, not silently kept.
   *
   * Each step is its own statement so one failing can't skip the others.
   */
  private async writeSlugRedirect(
    articleId: string,
    oldSlug: string,
    newSlug: string,
  ): Promise<void> {
    if (oldSlug === newSlug) return;
    await this.db
      .delete(schema.slugRedirects)
      .where(eq(schema.slugRedirects.oldSlug, newSlug));
    await this.db
      .update(schema.slugRedirects)
      .set({ newSlug, articleId })
      .where(eq(schema.slugRedirects.newSlug, oldSlug));
    await this.db
      .insert(schema.slugRedirects)
      .values({ id: nanoid(), oldSlug, newSlug, articleId })
      .onConflictDoUpdate({
        target: schema.slugRedirects.oldSlug,
        set: { newSlug, articleId },
      });
  }

  async updateArticle(
    id: string,
    data: ArticleUpdateInput,
  ): Promise<ArticleRecord> {
    const now = new Date().toISOString();

    // Capture pre-update slug so we can write a redirect row if it changes.
    const before = data.slug !== undefined ? await this.getArticle(id) : null;

    const updateFields: Record<string, unknown> = { updatedAt: now };
    if (data.slug !== undefined) {
      const normalized = slugify(data.slug);
      if (!normalized) {
        throw new Error(
          "Slug must contain at least one ASCII letter or digit.",
        );
      }
      updateFields.slug = normalized;
      // Redirect rows are written only AFTER the articles UPDATE below
      // succeeds — a rename that fails (e.g. the slug is taken by another
      // article) must not leave a redirect pointing at someone else's URL.
    }
    if (data.coverMediaId !== undefined)
      updateFields.coverMediaId = data.coverMediaId;
    if (data.categoryId !== undefined)
      updateFields.categoryId = data.categoryId;
    if (data.status !== undefined) updateFields.status = data.status;
    if (data.publishedAt !== undefined)
      updateFields.publishedAt = data.publishedAt;
    if (data.commentsMode !== undefined)
      updateFields.commentsMode = data.commentsMode;

    await this.db
      .update(schema.articles)
      .set(updateFields)
      .where(eq(schema.articles.id, id));

    if (
      before &&
      typeof updateFields.slug === "string" &&
      before.slug !== updateFields.slug
    ) {
      await this.writeSlugRedirect(id, before.slug, updateFields.slug);
    }

    // Update localizations
    if (data.localizations) {
      for (const [locale, content] of Object.entries(data.localizations)) {
        if (!content) continue;
        const existing = await this.db
          .select()
          .from(schema.articleLocalizations)
          .where(
            and(
              eq(schema.articleLocalizations.articleId, id),
              eq(schema.articleLocalizations.locale, locale as Locale),
            ),
          )
          .get();

        if (existing) {
          await this.db
            .update(schema.articleLocalizations)
            .set({
              title: content.title,
              excerpt: content.excerpt ?? "",
              body: content.body,
              seoTitle: content.seoTitle,
              seoDescription: content.seoDescription,
            })
            .where(eq(schema.articleLocalizations.id, existing.id));
        } else {
          await this.db.insert(schema.articleLocalizations).values({
            id: nanoid(),
            articleId: id,
            locale: locale as Locale,
            title: content.title,
            excerpt: content.excerpt ?? "",
            body: content.body,
            seoTitle: content.seoTitle,
            seoDescription: content.seoDescription,
          });
        }

        // Snapshot the new state. Versions only ever capture content
        // that's actually being saved, never an unchanged side of a
        // bilingual save.
        await this.snapshotVersion({
          articleId: id,
          locale: locale as Locale,
          title: content.title,
          excerpt: content.excerpt ?? null,
          body: content.body,
          seoTitle: content.seoTitle ?? null,
          seoDescription: content.seoDescription ?? null,
          actorId: data.actorId,
        });
      }
    }

    // Update tags
    if (data.tagIds !== undefined) {
      await this.db
        .delete(schema.articleTags)
        .where(eq(schema.articleTags.articleId, id));
      for (const tagId of data.tagIds) {
        await this.db
          .insert(schema.articleTags)
          .values({ articleId: id, tagId });
      }
    }

    this.invalidate("articles");

    return (await this.getArticle(id))!;
  }

  async deleteArticle(id: string): Promise<void> {
    await this.db.delete(schema.articles).where(eq(schema.articles.id, id));
    this.invalidate("articles");
  }

  private async hydrateArticle(
    article: typeof schema.articles.$inferSelect,
  ): Promise<ArticleRecord> {
    const [localizations, tagRows] = await Promise.all([
      this.db
        .select()
        .from(schema.articleLocalizations)
        .where(eq(schema.articleLocalizations.articleId, article.id))
        .all(),
      this.db
        .select()
        .from(schema.articleTags)
        .where(eq(schema.articleTags.articleId, article.id))
        .all(),
    ]);

    const locMap: ArticleRecord["localizations"] = {};
    for (const loc of localizations) {
      locMap[loc.locale as Locale] = {
        title: loc.title,
        excerpt: loc.excerpt ?? "",
        body: loc.body,
        seoTitle: loc.seoTitle ?? undefined,
        seoDescription: loc.seoDescription ?? undefined,
      };
    }

    return {
      id: article.id,
      slug: article.slug,
      coverMediaId: article.coverMediaId,
      categoryId: article.categoryId,
      status: article.status as ArticleRecord["status"],
      authorId: article.authorId,
      publishedAt: article.publishedAt,
      commentsMode: article.commentsMode as ArticleRecord["commentsMode"],
      createdAt: article.createdAt,
      updatedAt: article.updatedAt,
      tagIds: tagRows.map((r) => r.tagId),
      localizations: locMap,
    };
  }

  // ─── Categories ────────────────────────────────────────

  async getCategory(id: string): Promise<CategoryRecord | null> {
    const cat = await this.db
      .select()
      .from(schema.categories)
      .where(eq(schema.categories.id, id))
      .get();

    if (!cat) return null;
    return this.hydrateCategory(cat);
  }

  async listCategories(): Promise<CategoryRecord[]> {
    // 2 queries total, not 1 + N. This runs on every blog page render,
    // so the per-row version cost one query per category site-wide.
    const cats = await this.db.select().from(schema.categories).all();
    if (cats.length === 0) return [];

    const locs = await this.loadChunked(
      cats.map((c) => c.id),
      (chunk) =>
        this.db
          .select()
          .from(schema.categoryLocalizations)
          .where(inArray(schema.categoryLocalizations.categoryId, chunk))
          .all(),
    );

    const byCategory = new Map<string, CategoryRecord["localizations"]>();
    for (const loc of locs) {
      const bucket = byCategory.get(loc.categoryId) ?? {};
      bucket[loc.locale as Locale] = {
        name: loc.name,
        description: loc.description ?? undefined,
      };
      byCategory.set(loc.categoryId, bucket);
    }

    return cats.map((c) => ({
      id: c.id,
      slug: c.slug,
      createdAt: c.createdAt,
      localizations: byCategory.get(c.id) ?? {},
    }));
  }

  async createCategory(data: {
    slug: string;
    localizations: CategoryRecord["localizations"];
  }): Promise<CategoryRecord> {
    const id = nanoid();
    await this.db.insert(schema.categories).values({
      id,
      slug: data.slug,
    });

    for (const [locale, content] of Object.entries(data.localizations)) {
      if (!content) continue;
      await this.db.insert(schema.categoryLocalizations).values({
        id: nanoid(),
        categoryId: id,
        locale: locale as Locale,
        name: content.name,
        description: content.description,
      });
    }

    this.invalidate("categories", "articles");

    return (await this.getCategory(id))!;
  }

  async updateCategory(
    id: string,
    data: Partial<Pick<CategoryRecord, "slug" | "localizations">>,
  ): Promise<CategoryRecord> {
    if (data.slug) {
      await this.db
        .update(schema.categories)
        .set({ slug: data.slug })
        .where(eq(schema.categories.id, id));
    }

    if (data.localizations) {
      for (const [locale, content] of Object.entries(data.localizations)) {
        if (!content) continue;
        const existing = await this.db
          .select()
          .from(schema.categoryLocalizations)
          .where(
            and(
              eq(schema.categoryLocalizations.categoryId, id),
              eq(schema.categoryLocalizations.locale, locale as Locale),
            ),
          )
          .get();

        if (existing) {
          await this.db
            .update(schema.categoryLocalizations)
            .set({ name: content.name, description: content.description })
            .where(eq(schema.categoryLocalizations.id, existing.id));
        } else {
          await this.db.insert(schema.categoryLocalizations).values({
            id: nanoid(),
            categoryId: id,
            locale: locale as Locale,
            name: content.name,
            description: content.description,
          });
        }
      }
    }

    this.invalidate("categories", "articles");

    return (await this.getCategory(id))!;
  }

  async deleteCategory(id: string): Promise<void> {
    await this.db.delete(schema.categories).where(eq(schema.categories.id, id));
    // Articles embed their category when populated, so their cached
    // payloads are stale too.
    this.invalidate("categories", "articles");
  }

  private async hydrateCategory(
    cat: typeof schema.categories.$inferSelect,
  ): Promise<CategoryRecord> {
    const locs = await this.db
      .select()
      .from(schema.categoryLocalizations)
      .where(eq(schema.categoryLocalizations.categoryId, cat.id))
      .all();

    const locMap: CategoryRecord["localizations"] = {};
    for (const loc of locs) {
      locMap[loc.locale as Locale] = {
        name: loc.name,
        description: loc.description ?? undefined,
      };
    }

    return {
      id: cat.id,
      slug: cat.slug,
      createdAt: cat.createdAt,
      localizations: locMap,
    };
  }

  // ─── Tags ──────────────────────────────────────────────

  async getTag(id: string): Promise<TagRecord | null> {
    const tag = await this.db
      .select()
      .from(schema.tags)
      .where(eq(schema.tags.id, id))
      .get();

    if (!tag) return null;
    return this.hydrateTag(tag);
  }

  async listTags(): Promise<TagRecord[]> {
    // 2 queries total, not 1 + N — same fix as listCategories, and the
    // same hot path (tag chips render on every blog index).
    const allTags = await this.db.select().from(schema.tags).all();
    if (allTags.length === 0) return [];

    const locs = await this.loadChunked(
      allTags.map((t) => t.id),
      (chunk) =>
        this.db
          .select()
          .from(schema.tagLocalizations)
          .where(inArray(schema.tagLocalizations.tagId, chunk))
          .all(),
    );

    const byTag = new Map<string, TagRecord["localizations"]>();
    for (const loc of locs) {
      const bucket = byTag.get(loc.tagId) ?? {};
      bucket[loc.locale as Locale] = { name: loc.name };
      byTag.set(loc.tagId, bucket);
    }

    return allTags.map((t) => ({
      id: t.id,
      slug: t.slug,
      createdAt: t.createdAt,
      localizations: byTag.get(t.id) ?? {},
    }));
  }

  async createTag(data: {
    slug: string;
    localizations: TagRecord["localizations"];
  }): Promise<TagRecord> {
    const id = nanoid();
    await this.db.insert(schema.tags).values({ id, slug: data.slug });

    for (const [locale, content] of Object.entries(data.localizations)) {
      if (!content) continue;
      await this.db.insert(schema.tagLocalizations).values({
        id: nanoid(),
        tagId: id,
        locale: locale as Locale,
        name: content.name,
      });
    }

    this.invalidate("tags", "articles");

    return (await this.getTag(id))!;
  }

  async updateTag(
    id: string,
    data: Partial<Pick<TagRecord, "slug" | "localizations">>,
  ): Promise<TagRecord> {
    if (data.slug) {
      await this.db
        .update(schema.tags)
        .set({ slug: data.slug })
        .where(eq(schema.tags.id, id));
    }

    if (data.localizations) {
      for (const [locale, content] of Object.entries(data.localizations)) {
        if (!content) continue;
        const existing = await this.db
          .select()
          .from(schema.tagLocalizations)
          .where(
            and(
              eq(schema.tagLocalizations.tagId, id),
              eq(schema.tagLocalizations.locale, locale as Locale),
            ),
          )
          .get();

        if (existing) {
          await this.db
            .update(schema.tagLocalizations)
            .set({ name: content.name })
            .where(eq(schema.tagLocalizations.id, existing.id));
        } else {
          await this.db.insert(schema.tagLocalizations).values({
            id: nanoid(),
            tagId: id,
            locale: locale as Locale,
            name: content.name,
          });
        }
      }
    }

    this.invalidate("tags", "articles");

    return (await this.getTag(id))!;
  }

  async deleteTag(id: string): Promise<void> {
    await this.db.delete(schema.tags).where(eq(schema.tags.id, id));
    this.invalidate("tags", "articles");
  }

  private async hydrateTag(
    tag: typeof schema.tags.$inferSelect,
  ): Promise<TagRecord> {
    const locs = await this.db
      .select()
      .from(schema.tagLocalizations)
      .where(eq(schema.tagLocalizations.tagId, tag.id))
      .all();

    const locMap: TagRecord["localizations"] = {};
    for (const loc of locs) {
      locMap[loc.locale as Locale] = { name: loc.name };
    }

    return {
      id: tag.id,
      slug: tag.slug,
      createdAt: tag.createdAt,
      localizations: locMap,
    };
  }

  // ─── Site Settings ─────────────────────────────────────

  async getSettings(): Promise<SiteSettings> {
    const rows = await this.db.select().from(schema.siteSettings).all();
    const settings: Record<string, unknown> = {
      siteName: "Khao Pad",
      defaultLocale: "en",
      supportedLocales: ["en", "th"],
    };

    for (const row of rows) {
      try {
        settings[row.key] = JSON.parse(row.value);
      } catch {
        settings[row.key] = row.value;
      }
    }

    return settings as SiteSettings;
  }

  async updateSettings(data: Partial<SiteSettings>): Promise<SiteSettings> {
    const now = new Date().toISOString();

    for (const [key, value] of Object.entries(data)) {
      // A `value` of `undefined` means "field omitted by the caller" — most
      // commonly an optional form field left blank. We treat that as a
      // delete so the row goes away (caller can re-create later) and the
      // NOT NULL `value` column never sees a null bind. `null` is treated
      // the same way for symmetry.
      if (value === undefined || value === null) {
        await this.db
          .delete(schema.siteSettings)
          .where(eq(schema.siteSettings.key, key));
        continue;
      }

      const serialized =
        typeof value === "string" ? value : JSON.stringify(value);
      const existing = await this.db
        .select()
        .from(schema.siteSettings)
        .where(eq(schema.siteSettings.key, key))
        .get();

      if (existing) {
        await this.db
          .update(schema.siteSettings)
          .set({ value: serialized, updatedAt: now })
          .where(eq(schema.siteSettings.key, key));
      } else {
        await this.db.insert(schema.siteSettings).values({
          key,
          value: serialized,
          updatedAt: now,
        });
      }
    }

    return this.getSettings();
  }

  // ─── Slug redirects (v1.6) ─────────────────────────────
  async resolveSlugRedirect(oldSlug: string): Promise<string | null> {
    const row = await this.db
      .select({ newSlug: schema.slugRedirects.newSlug })
      .from(schema.slugRedirects)
      .where(eq(schema.slugRedirects.oldSlug, oldSlug))
      .get();
    // A self-redirect (left by renames before redirects were written
    // after the update) would 301-loop forever; treat it as no redirect.
    if (!row || row.newSlug === oldSlug) return null;
    return row.newSlug;
  }

  // ─── Content blocks (v1.7) ─────────────────────────────

  async listContentBlocks(): Promise<ContentBlockRecord[]> {
    const rows = await this.db.select().from(schema.contentBlocks).all();
    return Promise.all(rows.map((r) => this.hydrateContentBlock(r)));
  }

  async getContentBlock(id: string): Promise<ContentBlockRecord | null> {
    const row = await this.db
      .select()
      .from(schema.contentBlocks)
      .where(eq(schema.contentBlocks.id, id))
      .get();
    if (!row) return null;
    return this.hydrateContentBlock(row);
  }

  async getContentBlockByKey(key: string): Promise<ContentBlockRecord | null> {
    const row = await this.db
      .select()
      .from(schema.contentBlocks)
      .where(eq(schema.contentBlocks.key, key))
      .get();
    if (!row) return null;
    return this.hydrateContentBlock(row);
  }

  async createContentBlock(data: {
    key: string;
    label: string;
    localizations: ContentBlockRecord["localizations"];
  }): Promise<ContentBlockRecord> {
    const id = nanoid();
    const now = new Date().toISOString();
    await this.db.insert(schema.contentBlocks).values({
      id,
      key: data.key,
      label: data.label,
      createdAt: now,
      updatedAt: now,
    });
    for (const [locale, body] of Object.entries(data.localizations)) {
      if (!body) continue;
      await this.db.insert(schema.contentBlockLocalizations).values({
        id: nanoid(),
        blockId: id,
        locale: locale as Locale,
        body: body.body,
      });
    }
    return (await this.getContentBlock(id))!;
  }

  async updateContentBlock(
    id: string,
    data: Partial<{
      key: string;
      label: string;
      localizations: ContentBlockRecord["localizations"];
    }>,
  ): Promise<ContentBlockRecord> {
    const updateFields: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    if (data.key !== undefined) updateFields.key = data.key;
    if (data.label !== undefined) updateFields.label = data.label;
    await this.db
      .update(schema.contentBlocks)
      .set(updateFields)
      .where(eq(schema.contentBlocks.id, id));

    if (data.localizations) {
      for (const [locale, body] of Object.entries(data.localizations)) {
        if (!body) continue;
        const existing = await this.db
          .select()
          .from(schema.contentBlockLocalizations)
          .where(
            and(
              eq(schema.contentBlockLocalizations.blockId, id),
              eq(schema.contentBlockLocalizations.locale, locale as Locale),
            ),
          )
          .get();
        if (existing) {
          await this.db
            .update(schema.contentBlockLocalizations)
            .set({ body: body.body })
            .where(eq(schema.contentBlockLocalizations.id, existing.id));
        } else {
          await this.db.insert(schema.contentBlockLocalizations).values({
            id: nanoid(),
            blockId: id,
            locale: locale as Locale,
            body: body.body,
          });
        }
      }
    }
    return (await this.getContentBlock(id))!;
  }

  async deleteContentBlock(id: string): Promise<void> {
    await this.db
      .delete(schema.contentBlocks)
      .where(eq(schema.contentBlocks.id, id));
  }

  private async hydrateContentBlock(
    block: typeof schema.contentBlocks.$inferSelect,
  ): Promise<ContentBlockRecord> {
    const locs = await this.db
      .select()
      .from(schema.contentBlockLocalizations)
      .where(eq(schema.contentBlockLocalizations.blockId, block.id))
      .all();
    const localizations: ContentBlockRecord["localizations"] = {};
    for (const loc of locs) {
      localizations[loc.locale as Locale] = { body: loc.body };
    }
    return {
      id: block.id,
      key: block.key,
      label: block.label,
      createdAt: block.createdAt,
      updatedAt: block.updatedAt,
      localizations,
    };
  }

  // ─── Pages (v1.7b) ──────────────────────────────────────

  async getPage(id: string): Promise<PageRecord | null> {
    const row = await this.db
      .select()
      .from(schema.pages)
      .where(eq(schema.pages.id, id))
      .get();
    if (!row) return null;
    return this.hydratePage(row);
  }

  async getPageBySlug(slug: string): Promise<PageRecord | null> {
    const row = await this.db
      .select()
      .from(schema.pages)
      .where(eq(schema.pages.slug, slug))
      .get();
    if (!row) return null;
    return this.hydratePage(row);
  }

  async listPages(filter?: PageFilter): Promise<PageRecord[]> {
    const conditions = [];
    if (filter?.status) {
      conditions.push(eq(schema.pages.status, filter.status));
    }
    if (filter?.onlyPublished) {
      const nowIso = new Date().toISOString();
      conditions.push(
        or(
          isNull(schema.pages.publishedAt),
          lte(schema.pages.publishedAt, nowIso),
        ),
      );
    }
    const rows = conditions.length
      ? await this.db
          .select()
          .from(schema.pages)
          .where(and(...conditions))
          .orderBy(desc(schema.pages.updatedAt))
          .all()
      : await this.db
          .select()
          .from(schema.pages)
          .orderBy(desc(schema.pages.updatedAt))
          .all();
    return Promise.all(rows.map((r) => this.hydratePage(r)));
  }

  async createPage(data: PageCreateInput): Promise<PageRecord> {
    const id = nanoid();
    const slug = data.slug
      ? slugify(data.slug)
      : generateSlugFromTitle(data.localizations.en.title);
    if (!slug) {
      throw new Error("Slug must be derivable from EN title or supplied.");
    }
    const now = new Date().toISOString();
    await this.db.insert(schema.pages).values({
      id,
      slug,
      parentId: data.parentId ?? null,
      template: data.template ?? "default",
      status: data.status ?? "draft",
      publishedAt: data.publishedAt ?? null,
      authorId: data.authorId,
      createdAt: now,
      updatedAt: now,
    });
    for (const [locale, content] of Object.entries(data.localizations)) {
      if (!content) continue;
      await this.db.insert(schema.pageLocalizations).values({
        id: nanoid(),
        pageId: id,
        locale: locale as Locale,
        title: content.title,
        body: content.body,
        seoTitle: content.seoTitle ?? null,
        seoDescription: content.seoDescription ?? null,
      });
    }
    this.invalidate("pages");
    return (await this.getPage(id))!;
  }

  async updatePage(id: string, data: PageUpdateInput): Promise<PageRecord> {
    const updateFields: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    // Pre-rename slug, so a changed URL can leave a 301 behind.
    let previousSlug: string | null = null;
    if (data.slug !== undefined) {
      const normalized = slugify(data.slug);
      if (!normalized) throw new Error("Empty slug");
      updateFields.slug = normalized;
      previousSlug = (await this.getPage(id))?.slug ?? null;
    }
    if (data.parentId !== undefined) updateFields.parentId = data.parentId;
    if (data.template !== undefined) updateFields.template = data.template;
    if (data.status !== undefined) updateFields.status = data.status;
    if (data.publishedAt !== undefined)
      updateFields.publishedAt = data.publishedAt;
    await this.db
      .update(schema.pages)
      .set(updateFields)
      .where(eq(schema.pages.id, id));

    // Written only after the UPDATE succeeded: a rename that fails (slug
    // taken) must not leave a redirect pointing at another page.
    if (
      previousSlug &&
      typeof updateFields.slug === "string" &&
      previousSlug !== updateFields.slug
    ) {
      await recordSlugChange(this.db, "", previousSlug, updateFields.slug);
    }

    if (data.localizations) {
      for (const [locale, content] of Object.entries(data.localizations)) {
        if (!content) continue;
        const existing = await this.db
          .select()
          .from(schema.pageLocalizations)
          .where(
            and(
              eq(schema.pageLocalizations.pageId, id),
              eq(schema.pageLocalizations.locale, locale as Locale),
            ),
          )
          .get();
        if (existing) {
          await this.db
            .update(schema.pageLocalizations)
            .set({
              title: content.title,
              body: content.body,
              seoTitle: content.seoTitle ?? null,
              seoDescription: content.seoDescription ?? null,
            })
            .where(eq(schema.pageLocalizations.id, existing.id));
        } else {
          await this.db.insert(schema.pageLocalizations).values({
            id: nanoid(),
            pageId: id,
            locale: locale as Locale,
            title: content.title,
            body: content.body,
            seoTitle: content.seoTitle ?? null,
            seoDescription: content.seoDescription ?? null,
          });
        }
      }
    }
    this.invalidate("pages");
    return (await this.getPage(id))!;
  }

  async deletePage(id: string): Promise<void> {
    await this.db.delete(schema.pages).where(eq(schema.pages.id, id));
    this.invalidate("pages");
  }

  private async hydratePage(
    page: typeof schema.pages.$inferSelect,
  ): Promise<PageRecord> {
    const locs = await this.db
      .select()
      .from(schema.pageLocalizations)
      .where(eq(schema.pageLocalizations.pageId, page.id))
      .all();
    const localizations: PageRecord["localizations"] = {};
    for (const loc of locs) {
      const c: PageLocalizedContent = {
        title: loc.title,
        body: loc.body,
      };
      if (loc.seoTitle) c.seoTitle = loc.seoTitle;
      if (loc.seoDescription) c.seoDescription = loc.seoDescription;
      localizations[loc.locale as Locale] = c;
    }
    return {
      id: page.id,
      slug: page.slug,
      parentId: page.parentId,
      template: page.template as PageRecord["template"],
      status: page.status as PageRecord["status"],
      publishedAt: page.publishedAt,
      authorId: page.authorId,
      createdAt: page.createdAt,
      updatedAt: page.updatedAt,
      localizations,
    };
  }

  // ─── Navigation (v1.7b) ─────────────────────────────────

  async listMenus(): Promise<NavigationMenuRecord[]> {
    const menuRows = await this.db.select().from(schema.navigationMenus).all();
    return Promise.all(menuRows.map((m) => this.hydrateMenu(m)));
  }

  async getMenuByKey(key: string): Promise<NavigationMenuRecord | null> {
    const m = await this.db
      .select()
      .from(schema.navigationMenus)
      .where(eq(schema.navigationMenus.key, key))
      .get();
    if (!m) return null;
    return this.hydrateMenu(m);
  }

  async createMenu(data: {
    key: string;
    label: string;
  }): Promise<NavigationMenuRecord> {
    const id = nanoid();
    await this.db.insert(schema.navigationMenus).values({
      id,
      key: data.key,
      label: data.label,
    });
    const m = await this.db
      .select()
      .from(schema.navigationMenus)
      .where(eq(schema.navigationMenus.id, id))
      .get();
    return this.hydrateMenu(m!);
  }

  async deleteMenu(id: string): Promise<void> {
    await this.db
      .delete(schema.navigationMenus)
      .where(eq(schema.navigationMenus.id, id));
  }

  async createNavigationItem(
    data: NavigationItemCreateInput,
  ): Promise<NavigationItemRecord> {
    const id = nanoid();
    await this.db.insert(schema.navigationItems).values({
      id,
      menuId: data.menuId,
      parentId: data.parentId ?? null,
      position: data.position ?? 0,
      labels: JSON.stringify(data.labels),
      kind: data.kind,
      targetId: data.targetId ?? null,
      customUrl: checkedNavUrl(data.customUrl),
    });
    const row = await this.db
      .select()
      .from(schema.navigationItems)
      .where(eq(schema.navigationItems.id, id))
      .get();
    return this.toNavItem(row!);
  }

  async updateNavigationItem(
    id: string,
    data: NavigationItemUpdateInput,
  ): Promise<NavigationItemRecord> {
    const updateFields: Record<string, unknown> = {};
    if (data.parentId !== undefined) updateFields.parentId = data.parentId;
    if (data.position !== undefined) updateFields.position = data.position;
    if (data.labels !== undefined)
      updateFields.labels = JSON.stringify(data.labels);
    if (data.kind !== undefined) updateFields.kind = data.kind;
    if (data.targetId !== undefined) updateFields.targetId = data.targetId;
    if (data.customUrl !== undefined)
      updateFields.customUrl = checkedNavUrl(data.customUrl);
    await this.db
      .update(schema.navigationItems)
      .set(updateFields)
      .where(eq(schema.navigationItems.id, id));
    const row = await this.db
      .select()
      .from(schema.navigationItems)
      .where(eq(schema.navigationItems.id, id))
      .get();
    if (!row) throw new Error("Navigation item not found");
    return this.toNavItem(row);
  }

  /**
   * Deletes one item. Its direct sub-items are kept and move to the top
   * level of the menu, after the items already there and in their own
   * order, as the editor's delete dialog says. Before, they kept a
   * parent_id that pointed at the deleted row: the editor listed them at
   * the top level, but the site header (top-level items only) never
   * showed them again. One batch, so a failure leaves the menu as it was.
   */
  async deleteNavigationItem(id: string): Promise<void> {
    const items = schema.navigationItems;
    const item = await this.db
      .select({ menuId: items.menuId })
      .from(items)
      .where(eq(items.id, id))
      .get();
    if (!item) return;
    const [children, top] = await Promise.all([
      this.db
        .select({ id: items.id })
        .from(items)
        .where(eq(items.parentId, id))
        .orderBy(asc(items.position), asc(items.createdAt))
        .all(),
      this.db
        .select({ max: sql<number | null>`max(${items.position})` })
        .from(items)
        .where(and(eq(items.menuId, item.menuId), isNull(items.parentId)))
        .get(),
    ]);
    let position = (top?.max ?? -1) + 1;
    const moves = children.map((child) =>
      this.db
        .update(items)
        .set({ parentId: null, position: position++ })
        .where(eq(items.id, child.id)),
    );
    await this.db.batch([
      this.db.delete(items).where(eq(items.id, id)),
      ...moves,
    ] as const);
  }

  async reorderNavigationItems(
    menuId: string,
    updates: Array<{ id: string; position: number; parentId: string | null }>,
  ): Promise<void> {
    // Apply in sequence — D1 doesn't have a real bulk update path.
    // Bounds the work at O(N) for the menu's items.
    for (const u of updates) {
      await this.db
        .update(schema.navigationItems)
        .set({ position: u.position, parentId: u.parentId })
        .where(
          and(
            eq(schema.navigationItems.id, u.id),
            eq(schema.navigationItems.menuId, menuId),
          ),
        );
    }
  }

  private async hydrateMenu(
    menu: typeof schema.navigationMenus.$inferSelect,
  ): Promise<NavigationMenuRecord> {
    const itemRows = await this.db
      .select()
      .from(schema.navigationItems)
      .where(eq(schema.navigationItems.menuId, menu.id))
      .all();
    // Sort by parentId-then-position so consumers get a stable order.
    const items = itemRows.map((r) => this.toNavItem(r));
    items.sort((a, b) => {
      const pa = a.parentId ?? "";
      const pb = b.parentId ?? "";
      if (pa !== pb) return pa.localeCompare(pb);
      return a.position - b.position;
    });
    return {
      id: menu.id,
      key: menu.key,
      label: menu.label,
      createdAt: menu.createdAt,
      items,
    };
  }

  private toNavItem(
    row: typeof schema.navigationItems.$inferSelect,
  ): NavigationItemRecord {
    let labels: NavigationItemRecord["labels"] = {};
    try {
      const parsed = JSON.parse(row.labels);
      if (parsed && typeof parsed === "object") labels = parsed;
    } catch {
      // tolerate malformed json — fall back to empty so renders don't 500
    }
    return {
      id: row.id,
      menuId: row.menuId,
      parentId: row.parentId,
      position: row.position,
      labels,
      kind: row.kind as NavigationItemRecord["kind"],
      targetId: row.targetId,
      customUrl: row.customUrl,
      createdAt: row.createdAt,
    };
  }

  // ─── Forms (v2.0a) ──────────────────────────────────────

  async listForms(): Promise<FormRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.forms)
      .orderBy(desc(schema.forms.updatedAt))
      .all();
    return rows.map((r) => this.toForm(r));
  }

  async getForm(id: string): Promise<FormRecord | null> {
    const row = await this.db
      .select()
      .from(schema.forms)
      .where(eq(schema.forms.id, id))
      .get();
    return row ? this.toForm(row) : null;
  }

  async getFormByKey(key: string): Promise<FormRecord | null> {
    const row = await this.db
      .select()
      .from(schema.forms)
      .where(eq(schema.forms.key, key))
      .get();
    return row ? this.toForm(row) : null;
  }

  async createForm(data: {
    key: string;
    label: string;
    fields: FormField[];
    enabled?: boolean;
    successMessages?: FormRecord["successMessages"];
    createdBy?: string;
  }): Promise<FormRecord> {
    const id = nanoid();
    const now = new Date().toISOString();
    await this.db.insert(schema.forms).values({
      id,
      key: data.key,
      label: data.label,
      fields: JSON.stringify(data.fields),
      enabled: data.enabled ?? true,
      successMessages: data.successMessages
        ? JSON.stringify(data.successMessages)
        : null,
      createdBy: data.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    });
    return (await this.getForm(id))!;
  }

  async updateForm(
    id: string,
    data: Partial<{
      key: string;
      label: string;
      fields: FormField[];
      enabled: boolean;
      successMessages: FormRecord["successMessages"];
    }>,
  ): Promise<FormRecord> {
    const updateFields: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    if (data.key !== undefined) updateFields.key = data.key;
    if (data.label !== undefined) updateFields.label = data.label;
    if (data.fields !== undefined)
      updateFields.fields = JSON.stringify(data.fields);
    if (data.enabled !== undefined) updateFields.enabled = data.enabled;
    if (data.successMessages !== undefined)
      updateFields.successMessages = data.successMessages
        ? JSON.stringify(data.successMessages)
        : null;
    await this.db
      .update(schema.forms)
      .set(updateFields)
      .where(eq(schema.forms.id, id));
    return (await this.getForm(id))!;
  }

  async deleteForm(id: string): Promise<void> {
    await this.db.delete(schema.forms).where(eq(schema.forms.id, id));
  }

  async listFormSubmissions(
    formId: string,
    opts?: { status?: FormSubmissionStatus; limit?: number },
  ): Promise<FormSubmissionRecord[]> {
    const conditions = [eq(schema.formSubmissions.formId, formId)];
    if (opts?.status) {
      conditions.push(eq(schema.formSubmissions.status, opts.status));
    }
    const rows = await this.db
      .select()
      .from(schema.formSubmissions)
      .where(and(...conditions))
      .orderBy(desc(schema.formSubmissions.submittedAt))
      .limit(opts?.limit ?? 100)
      .all();
    return rows.map((r) => this.toFormSubmission(r));
  }

  async getFormSubmission(id: string): Promise<FormSubmissionRecord | null> {
    const row = await this.db
      .select()
      .from(schema.formSubmissions)
      .where(eq(schema.formSubmissions.id, id))
      .get();
    return row ? this.toFormSubmission(row) : null;
  }

  async createFormSubmission(data: {
    formId: string;
    data: Record<string, string>;
    ipHash?: string;
  }): Promise<FormSubmissionRecord> {
    const id = nanoid();
    await this.db.insert(schema.formSubmissions).values({
      id,
      formId: data.formId,
      data: JSON.stringify(data.data),
      ipHash: data.ipHash ?? null,
      status: "new",
    });
    return (await this.getFormSubmission(id))!;
  }

  async createFormSubmissionWithinLimit(
    data: {
      formId: string;
      data: Record<string, string>;
      ipHash?: string;
    },
    limit: RateLimitWindow,
  ): Promise<FormSubmissionRecord | null> {
    if (!data.ipHash) return this.createFormSubmission(data);
    const id = nanoid();
    const now = new Date();
    const cutoff = new Date(
      now.getTime() - limit.windowSeconds * 1000,
    ).toISOString();
    // INSERT … SELECT … WHERE (count) < max: D1 runs each statement
    // atomically, so a burst of parallel submissions cannot all read
    // "under the limit" before any of them inserts.
    const res = await this.db.run(sql`
      INSERT INTO form_submissions (id, form_id, data, ip_hash, submitted_at, status)
      SELECT ${id}, ${data.formId}, ${JSON.stringify(data.data)}, ${data.ipHash},
             ${now.toISOString()}, 'new'
       WHERE (SELECT COUNT(*) FROM form_submissions
               WHERE form_id = ${data.formId}
                 AND ip_hash = ${data.ipHash}
                 AND submitted_at >= ${cutoff}) < ${limit.max}`);
    if (!changedRows(res)) return null;
    return (await this.getFormSubmission(id))!;
  }

  async updateFormSubmission(
    id: string,
    data: Partial<{ status: FormSubmissionStatus; note: string | null }>,
  ): Promise<FormSubmissionRecord> {
    const updateFields: Record<string, unknown> = {};
    if (data.status !== undefined) updateFields.status = data.status;
    if (data.note !== undefined) updateFields.note = data.note;
    await this.db
      .update(schema.formSubmissions)
      .set(updateFields)
      .where(eq(schema.formSubmissions.id, id));
    return (await this.getFormSubmission(id))!;
  }

  async deleteFormSubmission(id: string): Promise<void> {
    await this.db
      .delete(schema.formSubmissions)
      .where(eq(schema.formSubmissions.id, id));
  }

  async countRecentSubmissions(
    formId: string,
    ipHash: string,
    sinceSeconds: number,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - sinceSeconds * 1000).toISOString();
    const rows = await this.db
      .select({ id: schema.formSubmissions.id })
      .from(schema.formSubmissions)
      .where(
        and(
          eq(schema.formSubmissions.formId, formId),
          eq(schema.formSubmissions.ipHash, ipHash),
          gte(schema.formSubmissions.submittedAt, cutoff),
        ),
      )
      .all();
    return rows.length;
  }

  private toForm(row: typeof schema.forms.$inferSelect): FormRecord {
    let fields: FormField[] = [];
    try {
      const parsed = JSON.parse(row.fields);
      if (Array.isArray(parsed)) fields = parsed;
    } catch {
      // tolerate malformed JSON; render an empty form rather than 500
    }
    let successMessages: FormRecord["successMessages"] = {};
    if (row.successMessages) {
      try {
        const parsed = JSON.parse(row.successMessages);
        if (parsed && typeof parsed === "object") successMessages = parsed;
      } catch {
        // ignore
      }
    }
    return {
      id: row.id,
      key: row.key,
      label: row.label,
      fields,
      enabled: Boolean(row.enabled),
      successMessages,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toFormSubmission(
    row: typeof schema.formSubmissions.$inferSelect,
  ): FormSubmissionRecord {
    let data: Record<string, string> = {};
    try {
      const parsed = JSON.parse(row.data);
      if (parsed && typeof parsed === "object") data = parsed;
    } catch {
      // ignore
    }
    return {
      id: row.id,
      formId: row.formId,
      data,
      submittedAt: row.submittedAt,
      ipHash: row.ipHash,
      status: row.status as FormSubmissionStatus,
      note: row.note,
    };
  }

  // ─── Newsletter subscribers (v2.0b) ────────────────────

  async listSubscribers(
    filter?: SubscriberFilter,
  ): Promise<SubscriberRecord[]> {
    const conditions = [];
    if (filter?.locale) {
      conditions.push(eq(schema.subscribers.locale, filter.locale));
    }
    if (filter?.onlyActive) {
      // active = confirmed AND not unsubscribed
      conditions.push(isNull(schema.subscribers.unsubscribedAt));
      // confirmedAt non-null
      // Drizzle doesn't have a clean "is not null" so use sql template
      conditions.push(sql`${schema.subscribers.confirmedAt} IS NOT NULL`);
    }
    const rows = conditions.length
      ? await this.db
          .select()
          .from(schema.subscribers)
          .where(and(...conditions))
          .orderBy(desc(schema.subscribers.createdAt))
          .limit(filter?.limit ?? 1000)
          .all()
      : await this.db
          .select()
          .from(schema.subscribers)
          .orderBy(desc(schema.subscribers.createdAt))
          .limit(filter?.limit ?? 1000)
          .all();
    return rows.map((r) => this.toSubscriber(r));
  }

  async countSubscribers(filter?: SubscriberFilter): Promise<number> {
    // Cheap: list ids only.
    const conditions = [];
    if (filter?.locale) {
      conditions.push(eq(schema.subscribers.locale, filter.locale));
    }
    if (filter?.onlyActive) {
      conditions.push(isNull(schema.subscribers.unsubscribedAt));
      conditions.push(sql`${schema.subscribers.confirmedAt} IS NOT NULL`);
    }
    const rows = conditions.length
      ? await this.db
          .select({ id: schema.subscribers.id })
          .from(schema.subscribers)
          .where(and(...conditions))
          .all()
      : await this.db
          .select({ id: schema.subscribers.id })
          .from(schema.subscribers)
          .all();
    return rows.length;
  }

  async getSubscriberByEmail(email: string): Promise<SubscriberRecord | null> {
    const row = await this.db
      .select()
      .from(schema.subscribers)
      .where(eq(schema.subscribers.email, email.trim().toLowerCase()))
      .get();
    return row ? this.toSubscriber(row) : null;
  }

  async getSubscriberByToken(token: string): Promise<SubscriberRecord | null> {
    const row = await this.db
      .select()
      .from(schema.subscribers)
      .where(eq(schema.subscribers.token, token))
      .get();
    return row ? this.toSubscriber(row) : null;
  }

  async createSubscriber(data: {
    email: string;
    locale: Locale;
    autoConfirm?: boolean;
    source?: SubscriberSource;
  }): Promise<SubscriberRecord> {
    const id = nanoid();
    const token = nanoid(24);
    const now = new Date().toISOString();
    await this.db.insert(schema.subscribers).values({
      id,
      email: data.email.trim().toLowerCase(),
      locale: data.locale,
      token,
      confirmedAt: data.autoConfirm ? now : null,
      source: data.source ?? "form",
    });
    const row = await this.db
      .select()
      .from(schema.subscribers)
      .where(eq(schema.subscribers.id, id))
      .get();
    return this.toSubscriber(row!);
  }

  async confirmSubscriber(token: string): Promise<SubscriberRecord | null> {
    const existing = await this.getSubscriberByToken(token);
    if (!existing) return null;
    // Idempotent: re-confirming a confirmed subscriber is a no-op.
    if (existing.confirmedAt) return existing;
    await this.db
      .update(schema.subscribers)
      .set({ confirmedAt: new Date().toISOString() })
      .where(eq(schema.subscribers.token, token));
    return this.getSubscriberByToken(token);
  }

  async unsubscribeByToken(token: string): Promise<SubscriberRecord | null> {
    const existing = await this.getSubscriberByToken(token);
    if (!existing) return null;
    if (existing.unsubscribedAt) return existing;
    await this.db
      .update(schema.subscribers)
      .set({ unsubscribedAt: new Date().toISOString() })
      .where(eq(schema.subscribers.token, token));
    return this.getSubscriberByToken(token);
  }

  async deleteSubscriber(id: string): Promise<void> {
    await this.db
      .delete(schema.subscribers)
      .where(eq(schema.subscribers.id, id));
  }

  private toSubscriber(
    row: typeof schema.subscribers.$inferSelect,
  ): SubscriberRecord {
    return {
      id: row.id,
      email: row.email,
      locale: row.locale as Locale,
      token: row.token,
      confirmedAt: row.confirmedAt,
      unsubscribedAt: row.unsubscribedAt,
      source: row.source,
      createdAt: row.createdAt,
    };
  }

  // ─── Comments (v2.0c) ───────────────────────────────────

  async listComments(filter?: CommentFilter): Promise<CommentRecord[]> {
    const conditions = [];
    if (filter?.articleId) {
      conditions.push(eq(schema.comments.articleId, filter.articleId));
    }
    if (filter?.status) {
      conditions.push(eq(schema.comments.status, filter.status));
    }
    const limit = filter?.limit ?? 50;
    const offset = filter?.page ? Math.max(0, (filter.page - 1) * limit) : 0;
    const query = this.db.select().from(schema.comments);
    const rows = await (
      conditions.length ? query.where(and(...conditions)) : query
    )
      .orderBy(desc(schema.comments.submittedAt))
      .limit(limit)
      .offset(offset)
      .all();
    return rows.map((r) => this.toComment(r));
  }

  async getComment(id: string): Promise<CommentRecord | null> {
    const row = await this.db
      .select()
      .from(schema.comments)
      .where(eq(schema.comments.id, id))
      .get();
    return row ? this.toComment(row) : null;
  }

  async createComment(data: CommentCreateInput): Promise<CommentRecord> {
    const id = nanoid();
    await this.db.insert(schema.comments).values({
      id,
      articleId: data.articleId,
      parentId: data.parentId ?? null,
      authorName: data.authorName,
      authorEmail: data.authorEmail,
      body: data.body,
      ipHash: data.ipHash ?? null,
      // status defaults to 'pending' via schema default
    });
    return (await this.getComment(id))!;
  }

  async createCommentWithinLimit(
    data: CommentCreateInput,
    limit: RateLimitWindow,
  ): Promise<CommentRecord | null> {
    if (!data.ipHash) return this.createComment(data);
    const id = nanoid();
    const now = new Date();
    const cutoff = new Date(
      now.getTime() - limit.windowSeconds * 1000,
    ).toISOString();
    // Same single-statement check-and-insert as form submissions.
    const res = await this.db.run(sql`
      INSERT INTO comments (id, article_id, parent_id, author_name, author_email, body, status, ip_hash, submitted_at)
      SELECT ${id}, ${data.articleId}, ${data.parentId ?? null}, ${data.authorName},
             ${data.authorEmail}, ${data.body}, 'pending', ${data.ipHash},
             ${now.toISOString()}
       WHERE (SELECT COUNT(*) FROM comments
               WHERE article_id = ${data.articleId}
                 AND ip_hash = ${data.ipHash}
                 AND submitted_at >= ${cutoff}) < ${limit.max}`);
    if (!changedRows(res)) return null;
    return (await this.getComment(id))!;
  }

  async updateComment(
    id: string,
    data: { status: CommentStatus; moderatedBy: string },
  ): Promise<CommentRecord> {
    await this.db
      .update(schema.comments)
      .set({
        status: data.status,
        moderatedBy: data.moderatedBy,
        moderatedAt: new Date().toISOString(),
      })
      .where(eq(schema.comments.id, id));
    return (await this.getComment(id))!;
  }

  async deleteComment(id: string): Promise<void> {
    await this.db.delete(schema.comments).where(eq(schema.comments.id, id));
  }

  async countPendingComments(): Promise<number> {
    const rows = await this.db
      .select({ id: schema.comments.id })
      .from(schema.comments)
      .where(eq(schema.comments.status, "pending"))
      .all();
    return rows.length;
  }

  async countRecentComments(
    articleId: string,
    ipHash: string,
    sinceSeconds: number,
  ): Promise<number> {
    const cutoff = new Date(Date.now() - sinceSeconds * 1000).toISOString();
    const rows = await this.db
      .select({ id: schema.comments.id })
      .from(schema.comments)
      .where(
        and(
          eq(schema.comments.articleId, articleId),
          eq(schema.comments.ipHash, ipHash),
          gte(schema.comments.submittedAt, cutoff),
        ),
      )
      .all();
    return rows.length;
  }

  private toComment(row: typeof schema.comments.$inferSelect): CommentRecord {
    return {
      id: row.id,
      articleId: row.articleId,
      parentId: row.parentId,
      authorName: row.authorName,
      authorEmail: row.authorEmail,
      body: row.body,
      status: row.status as CommentStatus,
      ipHash: row.ipHash,
      submittedAt: row.submittedAt,
      moderatedBy: row.moderatedBy,
      moderatedAt: row.moderatedAt,
    };
  }

  // ─── Webhooks (v2.0d) ──────────────────────────────────

  async listWebhooks(): Promise<WebhookRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.webhooks)
      .orderBy(desc(schema.webhooks.createdAt))
      .all();
    return rows.map((r) => this.toWebhook(r));
  }

  async getWebhook(id: string): Promise<WebhookRecord | null> {
    const row = await this.db
      .select()
      .from(schema.webhooks)
      .where(eq(schema.webhooks.id, id))
      .get();
    return row ? this.toWebhook(row) : null;
  }

  async listWebhooksByEvent(event: WebhookEvent): Promise<WebhookRecord[]> {
    // SQLite has no native JSON-array filter; the events list per row
    // is small (≤ 6 today), so we filter in-memory after pulling the
    // enabled set. Cheap up to a few hundred webhooks total.
    const rows = await this.db
      .select()
      .from(schema.webhooks)
      .where(eq(schema.webhooks.enabled, true))
      .all();
    return rows
      .map((r) => this.toWebhook(r))
      .filter((w) => w.events.includes(event));
  }

  async createWebhook(data: WebhookCreateInput): Promise<WebhookRecord> {
    const id = nanoid();
    // 32 bytes = 256 bits of entropy. Shown to the operator at create
    // time; HMAC key for every delivery from this webhook.
    const secret = data.secret ?? nanoid(48);
    await this.db.insert(schema.webhooks).values({
      id,
      label: data.label,
      url: data.url,
      secret,
      events: JSON.stringify(data.events),
      enabled: data.enabled ?? true,
      format: data.format ?? "legacy",
      connectorId: data.connectorId ?? null,
      createdBy: data.createdBy ?? null,
    });
    return (await this.getWebhook(id))!;
  }

  async updateWebhook(
    id: string,
    data: WebhookUpdateInput,
  ): Promise<WebhookRecord> {
    const updateFields: Record<string, unknown> = {
      updatedAt: new Date().toISOString(),
    };
    if (data.label !== undefined) updateFields.label = data.label;
    if (data.url !== undefined) updateFields.url = data.url;
    if (data.events !== undefined)
      updateFields.events = JSON.stringify(data.events);
    if (data.enabled !== undefined) updateFields.enabled = data.enabled;
    await this.db
      .update(schema.webhooks)
      .set(updateFields)
      .where(eq(schema.webhooks.id, id));
    return (await this.getWebhook(id))!;
  }

  async deleteWebhook(id: string): Promise<void> {
    await this.db.delete(schema.webhooks).where(eq(schema.webhooks.id, id));
  }

  async rotateWebhookSecret(id: string): Promise<WebhookRecord> {
    await this.db
      .update(schema.webhooks)
      .set({
        secret: nanoid(48),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(schema.webhooks.id, id));
    return (await this.getWebhook(id))!;
  }

  async recordWebhookDelivery(data: {
    webhookId: string;
    event: WebhookEvent;
    payload: string;
    responseStatus: number | null;
    responseExcerpt: string | null;
    durationMs: number | null;
    attempt: number;
    nextAttemptAt: string | null;
    ok: boolean;
  }): Promise<WebhookDeliveryRecord> {
    const id = nanoid();
    await this.db.insert(schema.webhookDeliveries).values({
      id,
      webhookId: data.webhookId,
      event: data.event,
      payload: data.payload,
      responseStatus: data.responseStatus,
      responseExcerpt: data.responseExcerpt,
      durationMs: data.durationMs,
      attempt: data.attempt,
      nextAttemptAt: data.nextAttemptAt,
      ok: data.ok,
      eventId: id,
      status: data.ok ? "succeeded" : "failed",
      updatedAt: new Date().toISOString(),
    });
    const row = await this.db
      .select()
      .from(schema.webhookDeliveries)
      .where(eq(schema.webhookDeliveries.id, id))
      .get();
    return this.toWebhookDelivery(row!);
  }

  async listWebhookDeliveries(
    webhookId: string,
    limit = 50,
  ): Promise<WebhookDeliveryRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.webhookDeliveries)
      .where(eq(schema.webhookDeliveries.webhookId, webhookId))
      .orderBy(desc(schema.webhookDeliveries.createdAt))
      .limit(limit)
      .all();
    return rows.map((r) => this.toWebhookDelivery(r));
  }

  async createWebhookDelivery(data: {
    webhookId: string;
    event: WebhookEvent;
    eventId: string;
    payload: string;
    nextAttemptAt: string;
  }): Promise<WebhookDeliveryRecord> {
    const id = nanoid();
    const now = new Date().toISOString();
    await this.db.insert(schema.webhookDeliveries).values({
      id,
      webhookId: data.webhookId,
      event: data.event,
      eventId: data.eventId,
      payload: data.payload,
      responseStatus: null,
      responseExcerpt: null,
      durationMs: null,
      attempt: 0,
      nextAttemptAt: data.nextAttemptAt,
      ok: false,
      status: "pending",
      createdAt: now,
      updatedAt: now,
    });
    return (await this.getWebhookDelivery(id))!;
  }

  async getWebhookDelivery(id: string): Promise<WebhookDeliveryRecord | null> {
    const row = await this.db
      .select()
      .from(schema.webhookDeliveries)
      .where(eq(schema.webhookDeliveries.id, id))
      .get();
    return row ? this.toWebhookDelivery(row) : null;
  }

  async listDueWebhookDeliveries(
    now: string,
    limit: number,
  ): Promise<WebhookDeliveryRecord[]> {
    const d = schema.webhookDeliveries;
    const rows = await this.db
      .select()
      .from(d)
      .where(and(eq(d.status, "pending"), lte(d.nextAttemptAt, now)))
      .orderBy(d.nextAttemptAt)
      .limit(limit)
      .all();
    return rows.map((r) => this.toWebhookDelivery(r));
  }

  async claimWebhookDelivery(
    id: string,
    expected: string,
    leaseUntil: string,
  ): Promise<boolean> {
    const d = schema.webhookDeliveries;
    const res = await this.db
      .update(d)
      .set({ nextAttemptAt: leaseUntil })
      .where(
        and(
          eq(d.id, id),
          eq(d.status, "pending"),
          eq(d.nextAttemptAt, expected),
        ),
      )
      .run();
    return changedRows(res) > 0;
  }

  async finishWebhookDeliveryAttempt(
    id: string,
    data: {
      status: WebhookDeliveryStatus;
      attempt: number;
      nextAttemptAt: string | null;
      responseStatus: number | null;
      responseExcerpt: string | null;
      durationMs: number | null;
    },
  ): Promise<void> {
    const d = schema.webhookDeliveries;
    await this.db
      .update(d)
      .set({
        status: data.status,
        attempt: data.attempt,
        nextAttemptAt: data.status === "pending" ? data.nextAttemptAt : null,
        responseStatus: data.responseStatus,
        responseExcerpt: data.responseExcerpt,
        durationMs: data.durationMs,
        ok: data.status === "succeeded",
        updatedAt: new Date().toISOString(),
      })
      // Only a pending row takes an outcome: if the operator requeued or
      // the row was otherwise settled meanwhile, a late writer is ignored.
      .where(and(eq(d.id, id), eq(d.status, "pending")))
      .run();
  }

  async requeueWebhookDelivery(
    id: string,
    leaseUntil: string,
  ): Promise<WebhookDeliveryRecord | null> {
    const d = schema.webhookDeliveries;
    const res = await this.db
      .update(d)
      .set({
        status: "pending",
        attempt: 0,
        nextAttemptAt: leaseUntil,
        ok: false,
        updatedAt: new Date().toISOString(),
      })
      .where(and(eq(d.id, id), inArray(d.status, ["failed", "dead"])))
      .run();
    if (!changedRows(res)) return null;
    return this.getWebhookDelivery(id);
  }

  async listRecentWebhookDeliveries(
    opts: { limit?: number; statuses?: WebhookDeliveryStatus[] } = {},
  ): Promise<WebhookDeliveryRecord[]> {
    const d = schema.webhookDeliveries;
    const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
    const base = this.db.select().from(d);
    const filtered =
      opts.statuses && opts.statuses.length > 0
        ? base.where(inArray(d.status, opts.statuses))
        : base;
    const rows = await filtered.orderBy(desc(d.createdAt)).limit(limit).all();
    return rows.map((r) => this.toWebhookDelivery(r));
  }

  async pruneWebhookDeliveries(before: string, limit: number): Promise<number> {
    // Bounded per call so one sweep never turns into a huge delete.
    const res = await this.db.run(sql`
      DELETE FROM webhook_deliveries
       WHERE id IN (
         SELECT id FROM webhook_deliveries
          WHERE status IN ('succeeded', 'failed', 'dead')
            AND created_at < ${before}
          LIMIT ${limit})`);
    return changedRows(res);
  }

  private toWebhook(row: typeof schema.webhooks.$inferSelect): WebhookRecord {
    let events: WebhookEvent[] = [];
    try {
      const parsed = JSON.parse(row.events);
      if (Array.isArray(parsed)) events = parsed;
    } catch {
      // tolerate malformed JSON
    }
    return {
      id: row.id,
      label: row.label,
      url: row.url,
      secret: row.secret,
      events,
      enabled: Boolean(row.enabled),
      format: row.format ?? "legacy",
      connectorId: row.connectorId ?? null,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    };
  }

  private toWebhookDelivery(
    row: typeof schema.webhookDeliveries.$inferSelect,
  ): WebhookDeliveryRecord {
    return {
      id: row.id,
      webhookId: row.webhookId,
      event: row.event as WebhookEvent,
      payload: row.payload,
      responseStatus: row.responseStatus,
      responseExcerpt: row.responseExcerpt,
      durationMs: row.durationMs,
      attempt: row.attempt,
      nextAttemptAt: row.nextAttemptAt,
      ok: Boolean(row.ok),
      createdAt: row.createdAt,
      eventId: row.eventId ?? row.id,
      status: row.status,
      updatedAt: row.updatedAt,
    };
  }

  // ─── API keys (v2.0d) ──────────────────────────────────

  async listApiKeys(): Promise<ApiKeyRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.apiKeys)
      .orderBy(desc(schema.apiKeys.createdAt))
      .all();
    return rows.map((r) => this.toApiKey(r));
  }

  async getApiKey(id: string): Promise<ApiKeyRecord | null> {
    const row = await this.db
      .select()
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.id, id))
      .get();
    return row ? this.toApiKey(row) : null;
  }

  async authenticateApiKey(rawKey: string): Promise<ApiKeyRecord | null> {
    if (!rawKey) return null;
    const hash = await sha256Hex(rawKey);
    const row = await this.db
      .select()
      .from(schema.apiKeys)
      .where(eq(schema.apiKeys.keyHash, hash))
      .get();
    if (!row) return null;
    if (row.revokedAt) return null;
    if (row.expiresAt && row.expiresAt < new Date().toISOString()) return null;
    // Best-effort lastUsedAt bump. Don't await — the API request
    // shouldn't pay the write latency.
    void this.db
      .update(schema.apiKeys)
      .set({ lastUsedAt: new Date().toISOString() })
      .where(eq(schema.apiKeys.id, row.id));
    return this.toApiKey(row);
  }

  async createApiKey(data: ApiKeyCreateInput): Promise<ApiKeyCreateResult> {
    // 48-char URL-safe random key. Prefix by `kp_live_` so a leaked
    // string is recognizable to scanners (GitHub secret scanning,
    // etc.) and operators can spot it in logs.
    const id = nanoid();
    const rawKey = `kp_live_${nanoid(48)}`;
    const keyHash = await sha256Hex(rawKey);
    const prefix = rawKey.slice(0, 12);
    await this.db.insert(schema.apiKeys).values({
      id,
      label: data.label,
      keyHash,
      prefix,
      scopes: JSON.stringify(data.scopes),
      expiresAt: data.expiresAt ?? null,
      createdBy: data.createdBy ?? null,
    });
    const record = (await this.getApiKey(id))!;
    return { record, rawKey };
  }

  async revokeApiKey(id: string): Promise<void> {
    await this.db
      .update(schema.apiKeys)
      .set({ revokedAt: new Date().toISOString() })
      .where(eq(schema.apiKeys.id, id));
  }

  async deleteApiKey(id: string): Promise<void> {
    await this.db.delete(schema.apiKeys).where(eq(schema.apiKeys.id, id));
  }

  private toApiKey(row: typeof schema.apiKeys.$inferSelect): ApiKeyRecord {
    let scopes: ApiKeyScope[] = [];
    try {
      const parsed = JSON.parse(row.scopes);
      if (Array.isArray(parsed)) scopes = parsed;
    } catch {
      // tolerate
    }
    return {
      id: row.id,
      label: row.label,
      prefix: row.prefix,
      scopes,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      lastUsedAt: row.lastUsedAt,
      createdBy: row.createdBy,
      createdAt: row.createdAt,
    };
  }
}

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const buf = await crypto.subtle.digest("SHA-256", data);
  return Array.from(new Uint8Array(buf))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * A custom navigation URL as stored: null stays null, anything else must
 * pass {@link safeNavUrl} (relative path, http(s), mailto:, tel:). The
 * admin form checks first with a friendly message; this is the backstop
 * for every other caller.
 */
function checkedNavUrl(value: string | null | undefined): string | null {
  if (value == null || value.trim() === "") return null;
  const safe = safeNavUrl(value);
  if (!safe) throw new Error("Navigation URL is not allowed");
  return safe;
}

/**
 * FTS5 query with every whitespace-separated term quoted, so FTS5
 * operators in the input are matched as text. A trailing `*` on a term
 * is kept as a prefix match. Double quotes and the grouping parentheses
 * are dropped: with the trigram tokenizer (migration 0041) punctuation
 * inside a phrase is matched literally, so `"(fried"` would only find
 * the literal text "(fried". Null when nothing searchable is left.
 *
 *   `foo AND`      → `"foo" "AND"`
 *   `"unbalanced`  → `"unbalanced"`
 *   `NEAR( khao*`  → `"NEAR" "khao"*`
 */
export function quoteFtsTerms(input: string): string | null {
  const terms: string[] = [];
  for (const raw of input.split(/\s+/)) {
    const noQuotes = raw.replace(/["()]/g, "");
    const prefix = /[^*]\*+$/.test(noQuotes);
    const core = noQuotes.replace(/\*+$/, "").replace(/^\*+/, "");
    if (!core) continue;
    terms.push(`"${core}"${prefix ? "*" : ""}`);
  }
  return terms.length ? terms.join(" ") : null;
}
