// ─── Locale ──────────────────────────────────────────────
export type Locale = "en" | "th";

/** Default canonical locale for slugs and URL fallbacks. */
export const DEFAULT_LOCALE: Locale = "en";

// ─── Localized content (per language) ────────────────────
export interface LocalizedContent {
  title: string;
  excerpt: string;
  body: string; // markdown
  seoTitle?: string;
  seoDescription?: string;
}

/** v2.0c per-article comment policy. */
export type CommentsMode = "inherit" | "on" | "off";

// ─── Articles ────────────────────────────────────────────
export interface ArticleRecord {
  id: string;
  /**
   * URL slug. Always English (ASCII), shared across every locale.
   * Auto-generated from the English title by `slugify()` if the caller does not
   * supply one explicitly. Must match `/^[a-z0-9]+(?:-[a-z0-9]+)*$/`.
   */
  slug: string;
  coverMediaId: string | null;
  categoryId: string | null;
  tagIds: string[];
  authorId: string;
  status: "draft" | "published" | "archived";
  publishedAt: string | null;
  /** v2.0c per-article comment policy; defaults to `inherit`. */
  commentsMode: CommentsMode;
  createdAt: string;
  updatedAt: string;
  /**
   * Per-locale text. The English (`en`) entry is **required** when creating an
   * article because the slug is derived from its title.
   */
  localizations: Partial<Record<Locale, LocalizedContent>>;
}

export interface ArticleCreateInput {
  /**
   * Optional explicit slug. If omitted, the provider derives one from
   * `localizations.en.title` via `slugify()`. Must be ASCII (`a-z0-9-`).
   */
  slug?: string;
  coverMediaId?: string;
  categoryId?: string;
  tagIds?: string[];
  authorId: string;
  status?: ArticleRecord["status"];
  publishedAt?: string;
  /** v2.0c per-article comment policy. Defaults to `inherit`. */
  commentsMode?: CommentsMode;
  /** Must include `en` so the slug can be derived from the English title. */
  localizations: { en: LocalizedContent } & Partial<
    Record<Locale, LocalizedContent>
  >;
  /**
   * User who saved the snapshot. Stored on `article_versions.created_by`
   * so the history view can attribute each save. Optional; null when a
   * script (e.g. backfill, import) does the write.
   */
  actorId?: string;
}

export interface ArticleUpdateInput {
  /**
   * Slugs are immutable across locales but may be re-keyed by an admin (e.g. fixing a typo).
   * Other languages always reuse the same slug — there is no per-locale slug.
   */
  slug?: string;
  coverMediaId?: string | null;
  categoryId?: string | null;
  tagIds?: string[];
  status?: ArticleRecord["status"];
  publishedAt?: string | null;
  /** v2.0c per-article comment policy. */
  commentsMode?: CommentsMode;
  localizations?: Partial<Record<Locale, LocalizedContent>>;
  /** See `ArticleCreateInput.actorId`. */
  actorId?: string;
}

/** A single saved snapshot of an article localization. */
export interface ArticleVersionRecord {
  id: string;
  articleId: string;
  locale: Locale;
  /** Monotonic per (articleId, locale). v1 is the first save. */
  version: number;
  title: string;
  excerpt: string | null;
  body: string;
  seoTitle: string | null;
  seoDescription: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface ArticleFilter {
  status?: ArticleRecord["status"];
  categoryId?: string;
  tagId?: string;
  authorId?: string;
  locale?: Locale;
  search?: string;
  page?: number;
  limit?: number;
  /**
   * When true, the result excludes articles whose `publishedAt` is in
   * the future (scheduled posts). Always pass `true` from public reads.
   * Defaults to `false` so the CMS can show every article regardless of
   * schedule.
   */
  onlyPublished?: boolean;
}

// ─── Categories ──────────────────────────────────────────
export interface CategoryRecord {
  id: string;
  slug: string;
  createdAt: string;
  localizations: Partial<
    Record<Locale, { name: string; description?: string }>
  >;
}

// ─── Tags ────────────────────────────────────────────────
export interface TagRecord {
  id: string;
  slug: string;
  createdAt: string;
  localizations: Partial<Record<Locale, { name: string }>>;
}

// ─── Site Settings ───────────────────────────────────────
export interface SiteSettings {
  siteName: string;
  defaultLocale: Locale;
  supportedLocales: Locale[];
  cdnBaseUrl?: string;
  /**
   * v1.8: optional Cloudflare Web Analytics beacon token. Empty/
   * undefined disables the third-party beacon entirely. The
   * first-party D1 page-view counter runs regardless.
   */
  cfaToken?: string;
  /**
   * v2.0c: site-wide comments kill switch. Defaults to `false` so a
   * fresh deploy never accidentally exposes a comment form. Per-
   * article overrides via `articles.commentsMode` ("on" / "off")
   * still apply regardless.
   */
  commentsEnabled?: boolean;
  /**
   * #199: anonymous install telemetry opt-in. Absent/false = the
   * engine sends nothing, which is the deliberate default — khaopad
   * forks are typically commercial client sites, and phoning home from
   * someone else's production deployment is not the engine's call to
   * make. `KHAOPAD_TELEMETRY_DISABLED=1` overrides this to off
   * regardless. See docs/TELEMETRY.md.
   */
  telemetryEnabled?: boolean;
  /**
   * #193: opt-in plugin set. Slugs of OPTIONAL plugins (those whose
   * manifest declares `optional: true`) the operator switched on in
   * Settings → Features.
   *
   * Absent/empty = nothing optional is enabled, which is the intended
   * default for a fresh install: no Shop nav group, no /admin/reports
   * item, no Shop dashboard panel, and /admin/shop/* 404s. Enabling is
   * a plain settings write, so it takes effect on the next request
   * without a redeploy.
   *
   * Non-optional plugins are never listed here — they are active by
   * virtue of being installed.
   */
  enabledPlugins?: string[];
  /**
   * v3.16 (C4): operator address for new-paid-order notifications.
   * Empty/undefined disables the notification.
   */
  shopNotifyEmail?: string;
  /**
   * v3.17 (D5): merchant identity for finance reporting — the
   * ใบกำกับภาษี (Thai tax invoice) groundwork. Shown on the
   * /admin/reports header; the full per-order tax-invoice document is
   * deferred.
   */
  merchantLegalName?: string;
  /** 13-digit Thai tax id (เลขประจำตัวผู้เสียภาษี) — stored as text. */
  merchantTaxId?: string;
  /**
   * v3.17 (D6): design settings so two Khao Pad stores can look
   * different without a fork.
   *
   * `themePrimaryColor` — hex color (#rrggbb) mapped onto the
   * `--color-primary` CSS custom property by the (www) layout via an
   * inline style on the root element (SSR-safe — rendered into the
   * first HTML payload, so no flash of the default theme). Empty/
   * undefined keeps the built-in token from app.css.
   */
  themePrimaryColor?: string;
  /** v3.17 (D6): media id rendered as the public header logo when set. */
  themeLogoMediaId?: string;
  /**
   * #174 Step 5: theme tokens promoted from CSS into operator config.
   * The measured fork divergence (app.css 99 → 321 lines, zero conflicts
   * purely because upstream didn't touch the file that release) was brand
   * colors, a display font and component classes. TOKENS become settings
   * here; component classes stay theme-owned CSS on purpose — this is a
   * token seam, not a CSS editor.
   *
   * Every field maps 1:1 onto a CSS custom property the storefront
   * already consumes, applied by the (www) layout through the same
   * inline-style mechanism as `themePrimaryColor` (SSR-first, no flash
   * of the default look). Empty/undefined keeps the app.css default.
   *
   * All values are validated server-side by the settings action before
   * they can be stored, because they land inside a style attribute:
   * colors are strict #hex, the radius is a strict CSS length, and the
   * font-family is a conservative character whitelist.
   */
  /** Maps onto `--color-background` (strict #hex). */
  themeBackgroundColor?: string;
  /** Maps onto `--color-foreground` (strict #hex). */
  themeForegroundColor?: string;
  /** Maps onto `--color-accent` (strict #hex). */
  themeAccentColor?: string;
  /**
   * Maps onto `--radius`, the base corner radius the `--radius-sm/md/
   * lg/xl` scale in app.css is derived from. Strict CSS length
   * (`12px`, `0.75rem`, `1em`), capped at 100px / 10rem / 10em.
   */
  themeRadius?: string;
  /**
   * Maps onto `--font-display`, the heading font stack (falls back to
   * `--font-sans` in app.css when unset). Letters, digits, spaces,
   * commas and hyphens only — no quotes, so multi-word family names
   * are fine (`Playfair Display, serif`) but nothing that could break
   * out of a style attribute ever passes.
   */
  themeFontDisplay?: string;
  /**
   * v3.17 (D6): homepage hero copy per locale. A missing locale falls
   * back to en, then to the Paraglide site_name/site_description
   * defaults.
   */
  /**
   * 0051 / SEO: site title template for resource pages (products,
   * collections, articles, pages), e.g. `"{title} | {site}"`. Blank =
   * the bare page title. See `applyTitleTemplate` in $lib/seo/title-template.
   */
  seoTitleTemplate?: string;
  homepageHeroTitle?: Partial<Record<Locale, string>>;
  homepageHeroSubtitle?: Partial<Record<Locale, string>>;
  /**
   * PDPA consent v2 (/admin/privacy): the published privacy-policy
   * version. Changing it makes the cookie banner ask again. Default "1".
   */
  consentPolicyVersion?: string;
  /** Days to keep superseded consent records (default 1095). */
  consentRetentionDays?: number;
  /**
   * Marketing pixel ids (/admin/settings/pixels). Loaded in the browser
   * only after consent; see $lib/marketing/pixels. Server-side API
   * tokens are Worker secrets (docs/DEPLOYMENT.md).
   */
  pixelGa4Id?: string;
  pixelMetaId?: string;
  pixelTiktokId?: string;
  pixelLineTagId?: string;
  [key: string]: unknown;
}

// ─── Pagination ──────────────────────────────────────────
export interface PaginatedResult<T> {
  items: T[];
  total: number;
  page: number;
  limit: number;
}

// ─── Content Provider Interface ──────────────────────────
/** A single search hit, returned by `searchArticles`. */
export interface SearchHit {
  articleId: string;
  locale: string;
  title: string;
  /** A short HTML snippet around the matched terms (`<mark>…</mark>`). */
  snippet: string;
}

export interface SearchOptions {
  /** Restrict to a single locale. Defaults to all. */
  locale?: Locale;
  /** Hide articles whose `publishedAt` is in the future. */
  onlyPublished?: boolean;
  /** Hide draft/archived articles. */
  onlyPublishedStatus?: boolean;
  limit?: number;
  /**
   * Extra phrasings to match alongside the query, e.g. synonym variants
   * from `$lib/server/search/synonyms`. Ignored when the query uses raw
   * FTS5 syntax (quotes, parentheses, `*`, AND/OR/NOT/NEAR).
   */
  expansions?: readonly string[];
}

export interface ContentProvider {
  // Articles
  getArticle(id: string): Promise<ArticleRecord | null>;
  getArticleBySlug(slug: string): Promise<ArticleRecord | null>;
  listArticles(filter?: ArticleFilter): Promise<PaginatedResult<ArticleRecord>>;
  /**
   * Full-text search over article localizations. Returns top-N hits
   * ranked by FTS5's BM25 algorithm. The query string is passed
   * straight through to FTS5's `MATCH` operator — see SQLite's FTS5
   * docs for the supported syntax (phrase queries with quotes,
   * boolean AND/OR, prefix with `*`, etc.).
   */
  searchArticles(query: string, opts?: SearchOptions): Promise<SearchHit[]>;
  createArticle(data: ArticleCreateInput): Promise<ArticleRecord>;
  updateArticle(id: string, data: ArticleUpdateInput): Promise<ArticleRecord>;
  deleteArticle(id: string): Promise<void>;

  /**
   * Return every saved snapshot for an article, newest first. Empty
   * array means no edits have been made since the article was created
   * pre-versioning (article_versions was added in v1.5).
   */
  listArticleVersions(articleId: string): Promise<ArticleVersionRecord[]>;
  /** Return a single snapshot, or null if not found. */
  getArticleVersion(versionId: string): Promise<ArticleVersionRecord | null>;

  // Categories
  getCategory(id: string): Promise<CategoryRecord | null>;
  listCategories(): Promise<CategoryRecord[]>;
  createCategory(data: {
    slug: string;
    localizations: CategoryRecord["localizations"];
  }): Promise<CategoryRecord>;
  updateCategory(
    id: string,
    data: Partial<Pick<CategoryRecord, "slug" | "localizations">>,
  ): Promise<CategoryRecord>;
  deleteCategory(id: string): Promise<void>;

  // Tags
  getTag(id: string): Promise<TagRecord | null>;
  listTags(): Promise<TagRecord[]>;
  createTag(data: {
    slug: string;
    localizations: TagRecord["localizations"];
  }): Promise<TagRecord>;
  updateTag(
    id: string,
    data: Partial<Pick<TagRecord, "slug" | "localizations">>,
  ): Promise<TagRecord>;
  deleteTag(id: string): Promise<void>;

  // Site Settings
  getSettings(): Promise<SiteSettings>;
  updateSettings(data: Partial<SiteSettings>): Promise<SiteSettings>;

  // Slug redirects (v1.6)
  /**
   * Look up the new slug for a previously-renamed article. Returns
   * the new slug if found, or null if the lookup misses. The public
   * `/blog/[slug]` route consults this before throwing 404 so old
   * back-links keep working.
   */
  resolveSlugRedirect(oldSlug: string): Promise<string | null>;

  // Reusable content blocks (v1.7)
  listContentBlocks(): Promise<ContentBlockRecord[]>;
  getContentBlock(id: string): Promise<ContentBlockRecord | null>;
  getContentBlockByKey(key: string): Promise<ContentBlockRecord | null>;
  createContentBlock(data: {
    key: string;
    label: string;
    localizations: Partial<Record<Locale, { body: string }>>;
  }): Promise<ContentBlockRecord>;
  updateContentBlock(
    id: string,
    data: Partial<{
      key: string;
      label: string;
      localizations: Partial<Record<Locale, { body: string }>>;
    }>,
  ): Promise<ContentBlockRecord>;
  deleteContentBlock(id: string): Promise<void>;

  // Forms (v2.0a)
  listForms(): Promise<FormRecord[]>;
  getForm(id: string): Promise<FormRecord | null>;
  getFormByKey(key: string): Promise<FormRecord | null>;
  createForm(data: {
    key: string;
    label: string;
    fields: FormField[];
    enabled?: boolean;
    successMessages?: Partial<Record<Locale, string>>;
    createdBy?: string;
  }): Promise<FormRecord>;
  updateForm(
    id: string,
    data: Partial<{
      key: string;
      label: string;
      fields: FormField[];
      enabled: boolean;
      successMessages: Partial<Record<Locale, string>>;
    }>,
  ): Promise<FormRecord>;
  deleteForm(id: string): Promise<void>;

  // Newsletter subscribers (v2.0b)
  listSubscribers(filter?: SubscriberFilter): Promise<SubscriberRecord[]>;
  countSubscribers(filter?: SubscriberFilter): Promise<number>;
  getSubscriberByEmail(email: string): Promise<SubscriberRecord | null>;
  getSubscriberByToken(token: string): Promise<SubscriberRecord | null>;
  createSubscriber(data: {
    email: string;
    locale: Locale;
    /** Pre-confirm when the operator hasn't configured an email
     *  provider — single-opt-in mode (clearly documented in CMS). */
    autoConfirm?: boolean;
    source?: SubscriberSource;
  }): Promise<SubscriberRecord>;
  /** Stamp confirmedAt = now. Idempotent (re-confirming is a no-op). */
  confirmSubscriber(token: string): Promise<SubscriberRecord | null>;
  /** Stamp unsubscribedAt = now. Idempotent. */
  unsubscribeByToken(token: string): Promise<SubscriberRecord | null>;
  deleteSubscriber(id: string): Promise<void>;

  // Form submissions (v2.0a)
  listFormSubmissions(
    formId: string,
    opts?: {
      status?: FormSubmissionStatus;
      limit?: number;
    },
  ): Promise<FormSubmissionRecord[]>;
  getFormSubmission(id: string): Promise<FormSubmissionRecord | null>;
  createFormSubmission(data: {
    formId: string;
    data: Record<string, string>;
    ipHash?: string;
  }): Promise<FormSubmissionRecord>;
  updateFormSubmission(
    id: string,
    data: Partial<{ status: FormSubmissionStatus; note: string | null }>,
  ): Promise<FormSubmissionRecord>;
  deleteFormSubmission(id: string): Promise<void>;
  /**
   * Insert a submission only while this ipHash has fewer than
   * `limit.max` submissions to the form in the last
   * `limit.windowSeconds`. The check and the insert are ONE statement,
   * so parallel requests cannot all pass the check before any of them
   * writes. Returns null when the limit was reached. Without an ipHash
   * the row is always inserted.
   */
  createFormSubmissionWithinLimit(
    data: {
      formId: string;
      data: Record<string, string>;
      ipHash?: string;
    },
    limit: RateLimitWindow,
  ): Promise<FormSubmissionRecord | null>;
  /** Count submissions in the last N seconds matching this ipHash + form. */
  countRecentSubmissions(
    formId: string,
    ipHash: string,
    sinceSeconds: number,
  ): Promise<number>;

  // Pages (v1.7b)
  getPage(id: string): Promise<PageRecord | null>;
  getPageBySlug(slug: string): Promise<PageRecord | null>;
  listPages(filter?: PageFilter): Promise<PageRecord[]>;
  createPage(data: PageCreateInput): Promise<PageRecord>;
  updatePage(id: string, data: PageUpdateInput): Promise<PageRecord>;
  deletePage(id: string): Promise<void>;

  // Navigation (v1.7b)
  listMenus(): Promise<NavigationMenuRecord[]>;
  getMenuByKey(key: string): Promise<NavigationMenuRecord | null>;
  createMenu(data: {
    key: string;
    label: string;
  }): Promise<NavigationMenuRecord>;
  deleteMenu(id: string): Promise<void>;
  createNavigationItem(
    data: NavigationItemCreateInput,
  ): Promise<NavigationItemRecord>;
  updateNavigationItem(
    id: string,
    data: NavigationItemUpdateInput,
  ): Promise<NavigationItemRecord>;
  deleteNavigationItem(id: string): Promise<void>;
  /**
   * Reorder items within a menu in one shot. Each tuple is
   * `(itemId, position, parentId)` so a single drag-drop save can
   * move things around without cascading round-trips.
   */
  reorderNavigationItems(
    menuId: string,
    updates: Array<{
      id: string;
      position: number;
      parentId: string | null;
    }>,
  ): Promise<void>;

  // Comments (v2.0c)
  listComments(filter?: CommentFilter): Promise<CommentRecord[]>;
  getComment(id: string): Promise<CommentRecord | null>;
  createComment(data: CommentCreateInput): Promise<CommentRecord>;
  updateComment(
    id: string,
    data: { status: CommentStatus; moderatedBy: string },
  ): Promise<CommentRecord>;
  deleteComment(id: string): Promise<void>;
  /** Count pending comments site-wide for the sidebar badge. */
  countPendingComments(): Promise<number>;
  /**
   * Atomic rate-limited create; same contract as
   * `createFormSubmissionWithinLimit`, keyed on (articleId, ipHash).
   * Returns null when the limit was reached.
   */
  createCommentWithinLimit(
    data: CommentCreateInput,
    limit: RateLimitWindow,
  ): Promise<CommentRecord | null>;
  /**
   * Count comments from this ipHash for this article in the last
   * `sinceSeconds`. Mirrors `countRecentSubmissions` from v2.0a forms;
   * used by the public POST endpoint for rate limiting.
   */
  countRecentComments(
    articleId: string,
    ipHash: string,
    sinceSeconds: number,
  ): Promise<number>;

  // Webhooks (v2.0d)
  listWebhooks(): Promise<WebhookRecord[]>;
  getWebhook(id: string): Promise<WebhookRecord | null>;
  /** Returns webhooks with `enabled=true` AND subscribed to `event`. */
  listWebhooksByEvent(event: WebhookEvent): Promise<WebhookRecord[]>;
  createWebhook(data: WebhookCreateInput): Promise<WebhookRecord>;
  updateWebhook(id: string, data: WebhookUpdateInput): Promise<WebhookRecord>;
  deleteWebhook(id: string): Promise<void>;
  rotateWebhookSecret(id: string): Promise<WebhookRecord>;
  recordWebhookDelivery(data: {
    webhookId: string;
    event: WebhookEvent;
    payload: string;
    responseStatus: number | null;
    responseExcerpt: string | null;
    durationMs: number | null;
    attempt: number;
    nextAttemptAt: string | null;
    ok: boolean;
  }): Promise<WebhookDeliveryRecord>;
  listWebhookDeliveries(
    webhookId: string,
    limit?: number,
  ): Promise<WebhookDeliveryRecord[]>;
  /**
   * Durable delivery (#113). Insert a `pending` delivery of one event to
   * one webhook. `nextAttemptAt` is normally a claim lease: the caller
   * attempts it straight away, and the retry sweep only takes it over if
   * that attempt never reports back.
   */
  createWebhookDelivery(data: {
    webhookId: string;
    event: WebhookEvent;
    eventId: string;
    payload: string;
    nextAttemptAt: string;
  }): Promise<WebhookDeliveryRecord>;
  getWebhookDelivery(id: string): Promise<WebhookDeliveryRecord | null>;
  /** Pending deliveries due at `now`, oldest due first. */
  listDueWebhookDeliveries(
    now: string,
    limit: number,
  ): Promise<WebhookDeliveryRecord[]>;
  /**
   * Compare-and-set claim: moves `next_attempt_at` from `expected` to
   * `leaseUntil` only if the row is still pending at `expected`. True
   * when this caller won the row.
   */
  claimWebhookDelivery(
    id: string,
    expected: string,
    leaseUntil: string,
  ): Promise<boolean>;
  /** Record the outcome of an attempt on a pending delivery. */
  finishWebhookDeliveryAttempt(
    id: string,
    data: {
      status: WebhookDeliveryStatus;
      attempt: number;
      nextAttemptAt: string | null;
      responseStatus: number | null;
      responseExcerpt: string | null;
      durationMs: number | null;
    },
  ): Promise<void>;
  /**
   * Put a `failed` or `dead` delivery back to `pending` with a fresh
   * attempt budget, claimed until `leaseUntil`. Null if the row is
   * missing or not in a terminal failure state.
   */
  requeueWebhookDelivery(
    id: string,
    leaseUntil: string,
  ): Promise<WebhookDeliveryRecord | null>;
  /** Newest deliveries across all webhooks, optionally by status. */
  listRecentWebhookDeliveries(opts?: {
    limit?: number;
    statuses?: WebhookDeliveryStatus[];
  }): Promise<WebhookDeliveryRecord[]>;
  /** Delete up to `limit` terminal deliveries created before `before`. */
  pruneWebhookDeliveries(before: string, limit: number): Promise<number>;

  // API keys (v2.0d)
  listApiKeys(): Promise<ApiKeyRecord[]>;
  getApiKey(id: string): Promise<ApiKeyRecord | null>;
  /**
   * Look up an API key by its raw bearer token. Hashes the input
   * with SHA-256 and matches against `key_hash`. Returns null when
   * no match (or when expired / revoked) — caller treats null as
   * 401. Side-effect: bumps `lastUsedAt` on a hit, best-effort.
   */
  authenticateApiKey(rawKey: string): Promise<ApiKeyRecord | null>;
  createApiKey(data: ApiKeyCreateInput): Promise<ApiKeyCreateResult>;
  revokeApiKey(id: string): Promise<void>;
  deleteApiKey(id: string): Promise<void>;
}

// ─── Comments (v2.0c) ────────────────────────────────────

export type CommentStatus = "pending" | "approved" | "spam" | "archived";

export interface CommentRecord {
  id: string;
  articleId: string;
  parentId: string | null;
  authorName: string;
  /** Always collected, never displayed publicly. */
  authorEmail: string;
  /** Plain text — never markdown. */
  body: string;
  status: CommentStatus;
  ipHash: string | null;
  submittedAt: string;
  moderatedBy: string | null;
  moderatedAt: string | null;
}

/** A "at most `max` per `windowSeconds`" rate limit. */
export interface RateLimitWindow {
  max: number;
  windowSeconds: number;
}

export interface CommentCreateInput {
  articleId: string;
  parentId?: string | null;
  authorName: string;
  authorEmail: string;
  body: string;
  ipHash?: string;
}

export interface CommentFilter {
  articleId?: string;
  status?: CommentStatus;
  page?: number;
  limit?: number;
}

/** A reusable content snippet (v1.7). Per-locale body. */
export interface ContentBlockRecord {
  id: string;
  /** ASCII-only key referenced in shortcodes: `{{block:my-key}}`. */
  key: string;
  label: string;
  createdAt: string;
  updatedAt: string;
  localizations: Partial<Record<Locale, { body: string }>>;
}

// ─── Forms (v2.0a) ───────────────────────────────────────

/** A single field in a form definition. */
export type FormField =
  | {
      name: string;
      kind: "text";
      label: string;
      required?: boolean;
      placeholder?: string;
      maxLength?: number;
    }
  | {
      name: string;
      kind: "email";
      label: string;
      required?: boolean;
      placeholder?: string;
    }
  | {
      name: string;
      kind: "textarea";
      label: string;
      required?: boolean;
      placeholder?: string;
      rows?: number;
      maxLength?: number;
    }
  | { name: string; kind: "checkbox"; label: string; required?: boolean };

export type FormSubmissionStatus = "new" | "read" | "spam" | "archived";

export interface FormRecord {
  id: string;
  /** ASCII-only key. Used in the public endpoint URL. */
  key: string;
  label: string;
  fields: FormField[];
  enabled: boolean;
  /** Optional per-locale success message override. */
  successMessages: Partial<Record<Locale, string>>;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FormSubmissionRecord {
  id: string;
  formId: string;
  /** Field name → submitted value (always strings; checkboxes "on" / ""). */
  data: Record<string, string>;
  submittedAt: string;
  ipHash: string | null;
  status: FormSubmissionStatus;
  note: string | null;
}

// ─── Pages (v1.7b) ───────────────────────────────────────
// Static pages distinct from articles: About, Contact, Privacy, etc.
// Routed at (www)/[locale]/[...slug] catch-all so nested slugs work.

export type PageTemplate = "default" | "landing" | "legal";
export type PageStatus = "draft" | "published";

export interface PageLocalizedContent {
  title: string;
  body: string;
  seoTitle?: string;
  seoDescription?: string;
}

export interface PageRecord {
  id: string;
  /** ASCII slug; may include /-separated segments for nesting. */
  slug: string;
  /** Self-reference for tree views (id of another page) or null. */
  parentId: string | null;
  template: PageTemplate;
  status: PageStatus;
  publishedAt: string | null;
  authorId: string;
  createdAt: string;
  updatedAt: string;
  /** Per-locale content. EN is required at create time (slug source). */
  localizations: Partial<Record<Locale, PageLocalizedContent>>;
}

export interface PageCreateInput {
  slug?: string;
  parentId?: string | null;
  template?: PageTemplate;
  status?: PageStatus;
  publishedAt?: string | null;
  authorId: string;
  localizations: { en: PageLocalizedContent } & Partial<
    Record<Locale, PageLocalizedContent>
  >;
}

export interface PageUpdateInput {
  slug?: string;
  parentId?: string | null;
  template?: PageTemplate;
  status?: PageStatus;
  publishedAt?: string | null;
  localizations?: Partial<Record<Locale, PageLocalizedContent>>;
}

export interface PageFilter {
  status?: PageStatus;
  /** Hide future-dated published pages (public reads opt in). */
  onlyPublished?: boolean;
}

// ─── Navigation (v1.7b) ──────────────────────────────────
// Site-wide menu manager. Two stock menus by default (`primary`,
// `footer`); admins can add more. Each menu is an ordered tree of
// items pointing at internal entities or custom URLs.

export type NavigationItemKind =
  "article" | "category" | "tag" | "page" | "custom";

export interface NavigationItemRecord {
  id: string;
  menuId: string;
  parentId: string | null;
  position: number;
  /** Per-locale labels: `{ en: "About", th: "เกี่ยวกับ" }`. */
  labels: Partial<Record<Locale, string>>;
  kind: NavigationItemKind;
  /** Set when kind != 'custom'. The targeted entity's id. */
  targetId: string | null;
  /** Set when kind == 'custom'. The literal URL. */
  customUrl: string | null;
  createdAt: string;
}

export interface NavigationMenuRecord {
  id: string;
  /** Stable lookup key: 'primary', 'footer', etc. */
  key: string;
  label: string;
  createdAt: string;
  /** Pre-fetched + ordered tree of items. */
  items: NavigationItemRecord[];
}

export interface NavigationItemCreateInput {
  menuId: string;
  parentId?: string | null;
  position?: number;
  labels: Partial<Record<Locale, string>>;
  kind: NavigationItemKind;
  targetId?: string | null;
  customUrl?: string | null;
}

export interface NavigationItemUpdateInput {
  parentId?: string | null;
  position?: number;
  labels?: Partial<Record<Locale, string>>;
  kind?: NavigationItemKind;
  targetId?: string | null;
  customUrl?: string | null;
}

// ─── Newsletter (v2.0b) ──────────────────────────────────

export type SubscriberSource = string; // 'form' | 'import' | etc.

export interface SubscriberRecord {
  id: string;
  email: string;
  locale: Locale;
  /** URL-safe random token used for confirm + unsubscribe links. */
  token: string;
  /** Null = pending confirmation (double-opt-in not yet completed). */
  confirmedAt: string | null;
  unsubscribedAt: string | null;
  source: SubscriberSource;
  createdAt: string;
}

export interface SubscriberFilter {
  /** When set: only return rows with confirmedAt non-null AND
   *  unsubscribedAt null (the "active" set). */
  onlyActive?: boolean;
  /** When set: restrict to one locale (used by the digest sender). */
  locale?: Locale;
  limit?: number;
}

// ─── Webhooks (v2.0d) ────────────────────────────────────
//
// Webhook event types + registry moved to `$lib/plugins/webhook-events`
// so plugin code can `registerWebhookEvent()` from a client-safe
// module (SvelteKit refuses to import `$lib/server/*` into the client
// bundle). Re-exported here so existing imports (`from
// "$lib/server/content/types"`) keep working AND so type usages later
// in this file (e.g. WebhookRecord.events, ContentProvider methods)
// still resolve.
export type {
  KnownWebhookEvent,
  WebhookEvent,
} from "$lib/plugins/webhook-events";
export {
  registerWebhookEvent,
  listKnownWebhookEvents,
  WEBHOOK_EVENTS,
} from "$lib/plugins/webhook-events";
// Local alias so the WebhookEvent identifier resolves in type positions
// below (declarations in this file's remaining ~150 lines).
import type { WebhookEvent } from "$lib/plugins/webhook-events";
// Consumed only for the type-alias — the runtime version is re-exported above.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
type _WebhookEventTypeUsage = WebhookEvent;

export interface WebhookRecord {
  id: string;
  label: string;
  url: string;
  /** HMAC-SHA256 signing key for `Khaopad-Signature` (v2) and `X-Khaopad-Signature` (legacy). */
  secret: string;
  events: WebhookEvent[];
  enabled: boolean;
  /** Body format; absent means `legacy`. See the webhooks schema. */
  format?: WebhookFormat;
  /** Owning connector, for connector-managed subscriptions. */
  connectorId?: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export type WebhookFormat = "legacy" | "event_v1";

export interface WebhookCreateInput {
  label: string;
  url: string;
  events: WebhookEvent[];
  enabled?: boolean;
  createdBy?: string;
  /** Use this signing secret instead of generating one. */
  secret?: string;
  format?: WebhookFormat;
  connectorId?: string | null;
}

export interface WebhookUpdateInput {
  label?: string;
  url?: string;
  events?: WebhookEvent[];
  enabled?: boolean;
}

/** See migration 0043 for what each state means. */
export type WebhookDeliveryStatus = "pending" | "succeeded" | "failed" | "dead";

export interface WebhookDeliveryRecord {
  id: string;
  webhookId: string;
  event: WebhookEvent;
  /** Stable across attempts and webhooks (`X-Khaopad-Event-Id`). */
  eventId: string;
  status: WebhookDeliveryStatus;
  /** Stored as JSON string. */
  payload: string;
  responseStatus: number | null;
  responseExcerpt: string | null;
  durationMs: number | null;
  attempt: number;
  nextAttemptAt: string | null;
  ok: boolean;
  createdAt: string;
  updatedAt: string | null;
}

// ─── API keys (v2.0d) ────────────────────────────────────

/**
 * Permission strings for the public REST API. The `*:read` bundle is
 * the v2.0 default; finer-grained scopes can grow without a schema
 * change because we store them as JSON.
 */
export type { ApiKeyScope } from "$lib/api-scopes";
import type { ApiKeyScope } from "$lib/api-scopes";

export interface ApiKeyRecord {
  id: string;
  label: string;
  /** First 8 chars of the raw key, displayable in the CMS list. The
   *  full key cannot be recovered. */
  prefix: string;
  scopes: ApiKeyScope[];
  expiresAt: string | null;
  revokedAt: string | null;
  lastUsedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface ApiKeyCreateInput {
  label: string;
  scopes: ApiKeyScope[];
  /** Optional expiration. Null = never expires. */
  expiresAt?: string | null;
  createdBy?: string;
}

export interface ApiKeyCreateResult {
  record: ApiKeyRecord;
  /** The raw bearer token. Show this to the operator ONCE — we don't
   *  store it. */
  rawKey: string;
}
