import { sql } from "drizzle-orm";
import {
  index,
  sqliteTable,
  text,
  integer,
  primaryKey,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

// ─── Users & Auth (Better Auth managed) ──────────────────

export const users = sqliteTable("users", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" })
    .notNull()
    .default(false),
  image: text("image"),
  // `customer` (v3.17 D1): storefront shoppers created by the email-OTP
  // sign-in. Sits BELOW `author` in the hierarchy — every hasRole()
  // admin gate excludes it automatically.
  role: text("role", {
    enum: ["super_admin", "admin", "editor", "author", "customer"],
  })
    .notNull()
    .default("author"),
  // Admin UI language preference (e.g. "th"). Null = follow the
  // KP_ADMIN_LOCALE cookie, Accept-Language, then ADMIN_DEFAULT_LOCALE.
  adminLocale: text("admin_locale"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const sessions = sqliteTable("sessions", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  token: text("token").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  ipAddress: text("ip_address"),
  userAgent: text("user_agent"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const accounts = sqliteTable("accounts", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  accountId: text("account_id").notNull(),
  providerId: text("provider_id").notNull(),
  accessToken: text("access_token"),
  refreshToken: text("refresh_token"),
  accessTokenExpiresAt: text("access_token_expires_at"),
  refreshTokenExpiresAt: text("refresh_token_expires_at"),
  scope: text("scope"),
  idToken: text("id_token"),
  password: text("password"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const verifications = sqliteTable("verifications", {
  id: text("id").primaryKey(),
  identifier: text("identifier").notNull(),
  value: text("value").notNull(),
  expiresAt: text("expires_at").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Content ─────────────────────────────────────────────

export const categories = sqliteTable("categories", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const categoryLocalizations = sqliteTable("category_localizations", {
  id: text("id").primaryKey(),
  categoryId: text("category_id")
    .notNull()
    .references(() => categories.id, { onDelete: "cascade" }),
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  name: text("name").notNull(),
  description: text("description"),
});

export const tags = sqliteTable("tags", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const tagLocalizations = sqliteTable("tag_localizations", {
  id: text("id").primaryKey(),
  tagId: text("tag_id")
    .notNull()
    .references(() => tags.id, { onDelete: "cascade" }),
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  name: text("name").notNull(),
});

export const articles = sqliteTable("articles", {
  id: text("id").primaryKey(),
  slug: text("slug").notNull().unique(),
  coverMediaId: text("cover_media_id").references(() => media.id, {
    onDelete: "set null",
  }),
  categoryId: text("category_id").references(() => categories.id, {
    onDelete: "set null",
  }),
  authorId: text("author_id")
    .notNull()
    .references(() => users.id),
  status: text("status", { enum: ["draft", "published", "archived"] })
    .notNull()
    .default("draft"),
  publishedAt: text("published_at"),
  /**
   * v2.0c: per-article comment policy.
   *   `inherit` → use the site-wide `commentsEnabled` setting (default).
   *   `on`      → force comments on for this article.
   *   `off`     → force comments off for this article.
   * Site default (off) means a fresh deploy never accidentally exposes
   * a comment form before the operator chooses.
   */
  commentsMode: text("comments_mode", { enum: ["inherit", "on", "off"] })
    .notNull()
    .default("inherit"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const articleLocalizations = sqliteTable("article_localizations", {
  id: text("id").primaryKey(),
  articleId: text("article_id")
    .notNull()
    .references(() => articles.id, { onDelete: "cascade" }),
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  title: text("title").notNull(),
  excerpt: text("excerpt"),
  body: text("body").notNull(),
  seoTitle: text("seo_title"),
  seoDescription: text("seo_description"),
});

export const articleTags = sqliteTable(
  "article_tags",
  {
    articleId: text("article_id")
      .notNull()
      .references(() => articles.id, { onDelete: "cascade" }),
    tagId: text("tag_id")
      .notNull()
      .references(() => tags.id, { onDelete: "cascade" }),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.articleId, table.tagId] }),
  }),
);

// ─── Media ───────────────────────────────────────────────

export const media = sqliteTable("media", {
  id: text("id").primaryKey(),
  filename: text("filename").notNull(),
  r2Key: text("r2_key").notNull().unique(),
  mimeType: text("mime_type").notNull(),
  size: integer("size").notNull(),
  width: integer("width"),
  height: integer("height"),
  altText: text("alt_text"),
  /**
   * Parent folder (v1.7). Null = root. ON DELETE SET NULL so deleting
   * a folder doesn't take its assets with it — they fall back to the
   * root and the editor can reorganize from there.
   */
  folderId: text("folder_id"),
  uploadedBy: text("uploaded_by").references(() => users.id),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Media folders (v1.7) ────────────────────────────────
// Self-referential tree of folders. Backwards-compatible: existing
// rows on `media` keep folderId = null and live at the root. The
// CMS /admin/media page renders a left tree with folder CRUD.

export const mediaFolders = sqliteTable("media_folders", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  parentId: text("parent_id"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Site Settings ───────────────────────────────────────

export const siteSettings = sqliteTable("site_settings", {
  key: text("key").primaryKey(),
  value: text("value").notNull(), // JSON string
  // The SQL default (0042) covers raw-SQL writers such as seed scripts and
  // `wrangler d1 execute`; it produces the same ISO-8601 UTC shape as
  // `toISOString()`. Drizzle inserts still go through `$defaultFn`.
  updatedAt: text("updated_at")
    .notNull()
    .default(sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`)
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Audit Trail ─────────────────────────────────────────

export const auditLog = sqliteTable("audit_log", {
  id: text("id").primaryKey(),
  userId: text("user_id").references(() => users.id, { onDelete: "set null" }),
  action: text("action").notNull(),
  entityType: text("entity_type").notNull(),
  entityId: text("entity_id").notNull(),
  metadata: text("metadata"), // JSON
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Article versions ────────────────────────────────────
// Per-locale snapshot of article content at the moment of a change.
// One row per save. The live data lives in `article_localizations`;
// this table records the history. Queryable timeline + diff target.

export const articleVersions = sqliteTable("article_versions", {
  id: text("id").primaryKey(),
  articleId: text("article_id")
    .notNull()
    .references(() => articles.id, { onDelete: "cascade" }),
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  /**
   * Monotonic per (articleId, locale). The first save snapshot is
   * version 1, second is 2, etc. Computed at write time by counting
   * existing rows + 1 — racy under high concurrency but acceptable for
   * a single-editor CMS.
   */
  version: integer("version").notNull(),
  title: text("title").notNull(),
  excerpt: text("excerpt"),
  body: text("body").notNull(),
  seoTitle: text("seo_title"),
  seoDescription: text("seo_description"),
  /** The user who saved this version. Null when the version was
   *  written by a backfill script. */
  createdBy: text("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Slug redirects ──────────────────────────────────────
// When an admin renames an article slug, write a redirect row so the
// old URL keeps working with a 301. Permanent redirects (back-link
// preservation), not soft moves. The public /blog/[slug] route checks
// here before throwing 404.

export const slugRedirects = sqliteTable("slug_redirects", {
  id: text("id").primaryKey(),
  oldSlug: text("old_slug").notNull().unique(),
  newSlug: text("new_slug").notNull(),
  /** The article that owns the new slug. Cascades on delete so we
   *  don't keep redirects to dead articles. */
  articleId: text("article_id")
    .notNull()
    .references(() => articles.id, { onDelete: "cascade" }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Invitations ─────────────────────────────────────────
// One-shot signup links generated by an admin. The URL itself is the
// bearer credential — the token is a random base64 string stored
// plain-text. `acceptedAt` non-null means the link has been burned.

export const invitations = sqliteTable("invitations", {
  id: text("id").primaryKey(),
  email: text("email").notNull(),
  role: text("role", { enum: ["admin", "editor", "author"] }).notNull(),
  token: text("token").notNull().unique(),
  expiresAt: text("expires_at").notNull(),
  acceptedAt: text("accepted_at"),
  acceptedUserId: text("accepted_user_id").references(() => users.id, {
    onDelete: "set null",
  }),
  createdBy: text("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Pages (v1.7) ────────────────────────────────────────
// Static pages distinct from articles: about, contact, privacy, etc.
// Routed at (www)/[locale]/[...slug] catch-all so nested slugs like
// /about/team work. Reuses the markdown editor + per-locale content
// model. SEO fields piggyback the v1.6 <Seo> machinery.

export const pages = sqliteTable("pages", {
  id: text("id").primaryKey(),
  /** ASCII-only, may include nested segments (a-z0-9- separated by /). */
  slug: text("slug").notNull().unique(),
  /** Self-reference for tree views in the CMS. Null = top-level. */
  parentId: text("parent_id"),
  /** Soft layout hint (default | landing | legal). The public route
   *  uses this to pick a wrapper component. */
  template: text("template", { enum: ["default", "landing", "legal"] })
    .notNull()
    .$defaultFn(() => "default"),
  status: text("status", { enum: ["draft", "published"] })
    .notNull()
    .$defaultFn(() => "draft"),
  /** When set + status='published' + in the future, the page is
   *  scheduled — see scheduled-publishing pattern from v1.3. */
  publishedAt: text("published_at"),
  authorId: text("author_id")
    .notNull()
    .references(() => users.id),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const pageLocalizations = sqliteTable("page_localizations", {
  id: text("id").primaryKey(),
  pageId: text("page_id")
    .notNull()
    .references(() => pages.id, { onDelete: "cascade" }),
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  title: text("title").notNull(),
  body: text("body").notNull(),
  seoTitle: text("seo_title"),
  seoDescription: text("seo_description"),
});

// ─── Navigation (v1.7) ───────────────────────────────────
// Site-wide menu manager. Two stock menus by default (`primary`,
// `footer`); admins can add more. Each menu is an ordered tree of
// items pointing at internal entities or custom URLs.

export const navigationMenus = sqliteTable("navigation_menus", {
  id: text("id").primaryKey(),
  /** Stable lookup key: 'primary', 'footer', etc. Used by the layout
   *  hook to fetch the right menu. */
  key: text("key").notNull().unique(),
  label: text("label").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const navigationItems = sqliteTable("navigation_items", {
  id: text("id").primaryKey(),
  menuId: text("menu_id")
    .notNull()
    .references(() => navigationMenus.id, { onDelete: "cascade" }),
  /** Self-reference for nested menus. Null = top-level. */
  parentId: text("parent_id"),
  /** Position in the parent's children — lower comes first. */
  position: integer("position")
    .notNull()
    .$defaultFn(() => 0),
  /** Per-locale label JSON (`{"en":"About","th":"เกี่ยวกับ"}`). */
  labels: text("labels").notNull(),
  /** Either an internal target (`article:<id>`, `category:<id>`,
   *  `tag:<id>`, `page:<id>`) or 'custom'. The CMS UI splits the form
   *  by kind. */
  kind: text("kind", {
    enum: ["article", "category", "tag", "page", "custom"],
  }).notNull(),
  /** When kind != 'custom', the entity id. Otherwise null. */
  targetId: text("target_id"),
  /** When kind = 'custom', the literal URL. Otherwise null. */
  customUrl: text("custom_url"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Content blocks (v1.7) ───────────────────────────────
// Reusable snippets injected into article/page bodies via a
// `{{block:my-key}}` shortcode. Per-locale body so a CTA block can be
// translated. Authored as markdown; the renderer expands the
// shortcode server-side before passing to `marked`.

export const contentBlocks = sqliteTable("content_blocks", {
  id: text("id").primaryKey(),
  /** Lookup key. ASCII-only (a-z0-9-). Referenced from the shortcode. */
  key: text("key").notNull().unique(),
  /** Human label so editors can find blocks in the picker. */
  label: text("label").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const contentBlockLocalizations = sqliteTable(
  "content_block_localizations",
  {
    id: text("id").primaryKey(),
    blockId: text("block_id")
      .notNull()
      .references(() => contentBlocks.id, { onDelete: "cascade" }),
    locale: text("locale", { enum: ["th", "en"] }).notNull(),
    body: text("body").notNull(),
  },
);

// ─── Analytics (v1.8) ────────────────────────────────────
// Privacy-friendly counters: aggregated per (date, path) so a busy
// site stays bounded. No IP, no UA, no fingerprint — just one bump
// per request to a counter that already exists or gets inserted.
//
// `kind` tags the counter so the dashboard can join into articles /
// pages without parsing paths back. Empty string = "other" (e.g.
// `/`, `/blog` index).

export const pageViews = sqliteTable(
  "page_views",
  {
    /** UTC date in YYYY-MM-DD form (cheap to bucket on, sortable). */
    date: text("date").notNull(),
    /** Pathname including locale prefix; trailing slash stripped. */
    path: text("path").notNull(),
    kind: text("kind", {
      enum: ["article", "page", "blog_index", "home", "other"],
    }).notNull(),
    /** Article id, page id, or null when not entity-bound. */
    refId: text("ref_id"),
    count: integer("count")
      .notNull()
      .$defaultFn(() => 0),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.date, table.path] }),
  }),
);

// ─── Visitor sources (v4.6) ──────────────────────────────
// Same counter discipline as `page_views`, one dimension wider: the
// composite PK is (date, channel, source, medium, campaign, path) and
// the only payload is a count.
//
// The shape is the privacy guarantee. There is no id, no timestamp
// finer than the UTC date, and no session column — so a row says
// "N landings matched this description that day" and cannot say who,
// in what order, or whether N was one person or N people. A per-visit
// row carrying (timestamp, referrer, path) would reconstruct an
// individual's journey; this cannot, and must not grow a column that
// would let it.
//
// Every string dimension is normalised to a bounded token by
// `classifySource` (see ../analytics/sources.ts) before it reaches
// here, so a `?utm_source=<random>` spray collapses into "other"
// rather than growing the table.

export const visitorSources = sqliteTable(
  "visitor_sources",
  {
    /** UTC date in YYYY-MM-DD form. */
    date: text("date").notNull(),
    channel: text("channel", {
      enum: ["direct", "organic_search", "social", "referral", "internal"],
    }).notNull(),
    /** Referrer origin reduced to a known name, or utm_source. */
    source: text("source").notNull(),
    /** organic | social | referral | internal | none, or utm_medium. */
    medium: text("medium").notNull(),
    /** utm_campaign, or the literal "none" when untagged. */
    campaign: text("campaign").notNull(),
    /** Landing pathname including locale prefix; no querystring. */
    path: text("path").notNull(),
    count: integer("count")
      .notNull()
      .$defaultFn(() => 0),
  },
  (table) => ({
    pk: primaryKey({
      columns: [
        table.date,
        table.channel,
        table.source,
        table.medium,
        table.campaign,
        table.path,
      ],
    }),
  }),
);

// Anonymized search log (v1.8). Only the search term + date — no IP,
// no consent context (the search box is functional, not analytics-
// gated). Used to surface "what users wanted but didn't find" so
// editors can fill content gaps.

export const searchLog = sqliteTable("search_log", {
  id: text("id").primaryKey(),
  /** Lowercased trimmed query. */
  term: text("term").notNull(),
  /** True when searchArticles returned zero results. */
  noResults: integer("no_results", { mode: "boolean" }).notNull(),
  date: text("date").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Search synonyms (0050) ──────────────────────────────
// Admin-managed groups of interchangeable search terms ("น้ำหอม",
// "perfume", "fragrance"). Storefront product and article search expand
// a query with every other term of a matching group. Pure helpers in
// $lib/search/synonyms; data access in $lib/server/search/synonyms.

export const searchSynonyms = sqliteTable("search_synonyms", {
  id: text("id").primaryKey(),
  /** JSON array of terms, normalised by parseSynonymTerms(). */
  terms: text("terms").notNull(),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export type SearchSynonymRow = typeof searchSynonyms.$inferSelect;

// ─── Forms (v2.0a) ───────────────────────────────────────
// Editor builds a small form (contact, lead capture, RSVP, etc.) by
// declaring a list of fields as JSON. Public visitors submit; rows
// land in `form_submissions` for moderation. Honeypot + per-IP rate
// limit at the endpoint, no captcha by default.

export const forms = sqliteTable("forms", {
  id: text("id").primaryKey(),
  /** ASCII-only key referenced from public URLs and webhooks. */
  key: text("key").notNull().unique(),
  label: text("label").notNull(),
  /**
   * JSON array of FormField records. Authored in the CMS UI; rendered
   * verbatim on the public endpoint. Schema-less here so adding new
   * field kinds doesn't require a migration — see FormField in types.
   */
  fields: text("fields").notNull(),
  /** When false, the public endpoint returns 410 Gone. */
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /** Optional success-message override per locale (JSON {en:"…",th:"…"}). */
  successMessages: text("success_messages"),
  createdBy: text("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

export const formSubmissions = sqliteTable("form_submissions", {
  id: text("id").primaryKey(),
  formId: text("form_id")
    .notNull()
    .references(() => forms.id, { onDelete: "cascade" }),
  /** JSON map of field name → submitted value. Always strings. */
  data: text("data").notNull(),
  /** ISO timestamp when the submission landed. */
  submittedAt: text("submitted_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  /**
   * Single-byte hash of the requester's IP (truncated SHA-256).
   * Used for rate-limit + spam clustering. Never stored as the full
   * IP — privacy-by-default like the v1.8 page-views path.
   */
  ipHash: text("ip_hash"),
  /** Editor sets this in the CMS once they've reviewed the submission. */
  status: text("status", { enum: ["new", "read", "spam", "archived"] })
    .notNull()
    .default("new"),
  /** Optional one-liner the moderator adds. */
  note: text("note"),
});

// ─── Newsletter subscribers (v2.0b) ──────────────────────
// Visitors opt in via a public form. Double-opt-in: a confirm email
// goes out (when an email provider is configured) and the subscriber
// is "confirmed" only after they click the link. When no provider is
// configured, the row is created with confirmedAt=now (single-opt-in
// mode — clearly documented in /admin/settings).

export const subscribers = sqliteTable("subscribers", {
  id: text("id").primaryKey(),
  email: text("email").notNull().unique(),
  /** Preferred locale at signup. Used to pick the right digest body. */
  locale: text("locale", { enum: ["th", "en"] }).notNull(),
  /** Random URL-safe token for the confirm + unsubscribe links. */
  token: text("token").notNull().unique(),
  /** ISO timestamp once the subscriber clicked the confirm link.
   *  Null = pending confirmation. */
  confirmedAt: text("confirmed_at"),
  /** ISO timestamp once the subscriber unsubscribed. */
  unsubscribedAt: text("unsubscribed_at"),
  /** Where the subscriber came from: 'form' (default), 'import', etc. */
  source: text("source")
    .notNull()
    .$defaultFn(() => "form"),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Comments (v2.0c) ────────────────────────────────────
// Per-article comments with name + email + plain-text body. Default
// status `pending` so nothing goes public until the editor approves.
// Same honeypot + ip-hash + rate-limit pattern as the v2.0a forms
// machinery; the same helpers in $lib/server/forms get reused.
//
// `parentId` ships in the schema as forward-compat for threaded
// replies; the v2.0c UI is single-level only.

export const comments = sqliteTable("comments", {
  id: text("id").primaryKey(),
  articleId: text("article_id")
    .notNull()
    .references(() => articles.id, { onDelete: "cascade" }),
  parentId: text("parent_id"),
  authorName: text("author_name").notNull(),
  /**
   * Always collected, never displayed publicly. Useful for reply-via
   * -email and future gravatar lookup.
   */
  authorEmail: text("author_email").notNull(),
  /** Plain text — never markdown. Renderer escapes on output. */
  body: text("body").notNull(),
  status: text("status", {
    enum: ["pending", "approved", "spam", "archived"],
  })
    .notNull()
    .default("pending"),
  /** 16-char SHA-256 truncate; never the raw IP. Cluster key for rate
   *  limit + spam clustering, never an identifier. */
  ipHash: text("ip_hash"),
  submittedAt: text("submitted_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  /** Editor who flipped status. Null for un-moderated. */
  moderatedBy: text("moderated_by").references(() => users.id, {
    onDelete: "set null",
  }),
  moderatedAt: text("moderated_at"),
});

// ─── Webhooks (v2.0d) ────────────────────────────────────
// Editor-registered URLs that get pinged on platform events.
// The `secret` column holds an HMAC key generated server-side; the
// dispatcher signs every delivery with HMAC-SHA256 so receivers can
// verify the payload originated from this site. Best-effort delivery
// with retry — see webhook_deliveries below.

export const webhooks = sqliteTable("webhooks", {
  id: text("id").primaryKey(),
  /** Operator-facing label for the CMS list view. */
  label: text("label").notNull(),
  url: text("url").notNull(),
  /** HMAC-SHA256 signing key. Generated on create; shown to the
   *  operator only at create time. */
  secret: text("secret").notNull(),
  /** JSON array of event names this webhook subscribes to. */
  events: text("events").notNull(),
  enabled: integer("enabled", { mode: "boolean" }).notNull().default(true),
  /**
   * Body format (connectors phase 1). `legacy`: `{ eventId, event,
   * deliveredAt, data }` with the full payload. `event_v1`: the thin,
   * versioned event of the connector contract, `{ id, type, created_at,
   * api_version, data }`; receivers fetch the full record.
   */
  format: text("format", { enum: ["legacy", "event_v1"] })
    .notNull()
    .default("legacy"),
  /**
   * Set when a connector owns this subscription. Events that connector
   * caused (`origin_connector`) are never sent back to it, and
   * disconnecting it deletes the subscription.
   */
  connectorId: text("connector_id"),
  createdBy: text("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  updatedAt: text("updated_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// One delivery of one event to one webhook (#113, migration 0043),
// updated in place on every attempt. Rows written before 0043 are
// per-attempt records with a terminal status. Pending rows are drained
// by /api/webhooks/cron/retry; terminal rows older than the retention
// window are pruned by the same sweep. The CMS delivery log reads here.

export const webhookDeliveries = sqliteTable("webhook_deliveries", {
  id: text("id").primaryKey(),
  webhookId: text("webhook_id")
    .notNull()
    .references(() => webhooks.id, { onDelete: "cascade" }),
  event: text("event").notNull(),
  /** JSON payload that was sent (or attempted). */
  payload: text("payload").notNull(),
  /** HTTP status returned by the receiver, or null if the fetch
   *  itself threw (DNS, TLS, timeout). */
  responseStatus: integer("response_status"),
  /** First 256 chars of the receiver's response body for debugging. */
  responseExcerpt: text("response_excerpt"),
  /** Wall-clock ms taken by the fetch. */
  durationMs: integer("duration_ms"),
  /** Attempts made so far (0 until the first one finishes). */
  attempt: integer("attempt").notNull().default(1),
  /** While `status = 'pending'`: when the next attempt is due (or, while
   *  an attempt is in flight, when its claim lapses). Null otherwise. */
  nextAttemptAt: text("next_attempt_at"),
  ok: integer("ok", { mode: "boolean" }).notNull().default(false),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
  /** Stable event id, the same on every attempt and every webhook; sent
   *  as `X-Khaopad-Event-Id`. Null only on rows from before 0043 that
   *  the migration did not backfill. */
  eventId: text("event_id"),
  /** pending | succeeded | failed | dead — see migration 0043. */
  status: text("status", {
    enum: ["pending", "succeeded", "failed", "dead"],
  })
    .notNull()
    .default("pending"),
  /** Time of the last attempt or requeue. */
  updatedAt: text("updated_at"),
});

// ─── API keys (v2.0d) ────────────────────────────────────
// Bearer credentials for the public read-only REST API. The raw key
// is shown to the operator once at create time; we store only a
// SHA-256 hash so a leaked database row can't be used to authenticate.
//
// `scopes` is a JSON array of permission strings (e.g. ["articles:read"]).
// The default scope set is the read-everything bundle; future v2.x
// can grow finer-grained scopes without a migration.

export const apiKeys = sqliteTable("api_keys", {
  id: text("id").primaryKey(),
  label: text("label").notNull(),
  /** SHA-256 hex of the raw key. The raw key is shown ONCE at create
   *  time and never reconstructable from the database. */
  keyHash: text("key_hash").notNull().unique(),
  /** First 8 chars of the raw key, kept for the CMS list view so
   *  operators can match a key against a screenshot or password
   *  manager entry. The full key cannot be reconstructed from this. */
  prefix: text("prefix").notNull(),
  /** JSON array of scope strings. */
  scopes: text("scopes").notNull(),
  /** When set, the dispatcher rejects this key after the timestamp. */
  expiresAt: text("expires_at"),
  /** When set, the key is hard-revoked and rejected immediately. */
  revokedAt: text("revoked_at"),
  /** Last successful request (for the CMS list view). Best-effort. */
  lastUsedAt: text("last_used_at"),
  createdBy: text("created_by").references(() => users.id, {
    onDelete: "set null",
  }),
  createdAt: text("created_at")
    .notNull()
    .$defaultFn(() => new Date().toISOString()),
});

// ─── Admin API idempotency (connectors phase 1) ─────────────
//
// One row per (API key, Idempotency-Key) for POST/PUT calls on
// /api/v1/admin/*. A retry with the same key and the same request body
// within 24 hours replays the stored response; the same key with a
// different body is refused. Rows older than 24 hours are swept.

export const apiIdempotencyKeys = sqliteTable(
  "api_idempotency_keys",
  {
    apiKeyId: text("api_key_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    method: text("method").notNull(),
    path: text("path").notNull(),
    /** SHA-256 hex of method + path + raw body. */
    requestHash: text("request_hash").notNull(),
    status: integer("status").notNull(),
    responseBody: text("response_body").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.apiKeyId, t.idempotencyKey] }),
    createdIdx: index("api_idempotency_keys_created_at_idx").on(t.createdAt),
  }),
);

// ─── Connectors (connectors phase 1) ────────────────────
//
// One row per installed connection to another system (a POS, an
// accounting package, a marketplace import). The behaviour comes from a
// code-side manifest (`defineConnector`, src/lib/server/connectors);
// this row holds the install's state. Secret VALUES never live here:
// `secret_refs` names entries in the encrypted secrets registry.

export const CONNECTOR_STATUSES = [
  "pending",
  "active",
  "paused",
  "error",
  "disconnected",
] as const;
export type ConnectorStatus = (typeof CONNECTOR_STATUSES)[number];

export const connectors = sqliteTable(
  "connectors",
  {
    id: text("id").primaryKey(),
    /** Manifest id, e.g. 'tonbab'. */
    kind: text("kind").notNull(),
    status: text("status", { enum: CONNECTOR_STATUSES })
      .notNull()
      .default("pending"),
    /** Manifest-defined settings (JSON object). */
    config: text("config").notNull().default("{}"),
    /** Capabilities the admin switched on (JSON array of strings). */
    capabilities: text("capabilities").notNull().default("[]"),
    /** Names of secrets-registry entries this install owns (JSON array). */
    secretRefs: text("secret_refs").notNull().default("[]"),
    /** API key issued to the remote side, when it calls us. */
    apiKeyId: text("api_key_id").references(() => apiKeys.id, {
      onDelete: "set null",
    }),
    /** Outbound webhook subscription feeding the remote side. */
    webhookId: text("webhook_id"),
    /** Opaque poll cursor, advanced only after a page commits. */
    cursor: text("cursor"),
    lastRunAt: text("last_run_at"),
    lastInboundAt: text("last_inbound_at"),
    lastOutboundAt: text("last_outbound_at"),
    lastError: text("last_error"),
    lastErrorAt: text("last_error_at"),
    createdBy: text("created_by").references(() => users.id, {
      onDelete: "set null",
    }),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    kindIdx: index("connectors_kind_idx").on(t.kind),
  }),
);

// ─── Sync jobs (connectors phase 1) ─────────────────────
//
// Durable work queue for connectors, drained by the existing cron
// endpoint with the same retry schedule as webhook deliveries. A job
// carries at most 100 items so one run stays well inside a Worker's
// limits. `locked_until` is a lease: a job whose runner died is picked
// up again once the lease passes.

export const SYNC_JOB_STATUSES = [
  "queued",
  "running",
  "succeeded",
  "failed",
  "dead",
  "cancelled",
] as const;
export type SyncJobStatus = (typeof SYNC_JOB_STATUSES)[number];

export const syncJobs = sqliteTable(
  "sync_jobs",
  {
    id: text("id").primaryKey(),
    connectorId: text("connector_id")
      .notNull()
      .references(() => connectors.id, { onDelete: "cascade" }),
    /** Manifest job kind, e.g. 'orders.pull'. */
    kind: text("kind").notNull(),
    payload: text("payload").notNull().default("{}"),
    status: text("status", { enum: SYNC_JOB_STATUSES })
      .notNull()
      .default("queued"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: text("next_attempt_at").notNull(),
    lockedUntil: text("locked_until"),
    lastError: text("last_error"),
    /** Handler's summary of a finished run (JSON). */
    result: text("result"),
    /** Same key while queued/running = the same job (no duplicates). */
    dedupeKey: text("dedupe_key"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
    finishedAt: text("finished_at"),
  },
  (t) => ({
    dueIdx: index("sync_jobs_due_idx").on(t.status, t.nextAttemptAt),
    connectorIdx: index("sync_jobs_connector_created_idx").on(
      t.connectorId,
      t.createdAt,
    ),
    dedupeIdx: uniqueIndex("sync_jobs_dedupe_idx")
      .on(t.connectorId, t.dedupeKey)
      .where(sql`dedupe_key IS NOT NULL AND status IN ('queued', 'running')`),
  }),
);

// ─── Customer saved addresses (v3.17 D1) ─────────────────
// Saved shipping addresses for passwordless customer accounts. The
// column shape mirrors `OrderAddress` in $plugins/shop/order-service —
// a saved row converts to a checkout payload field-for-field.

export const customerAddresses = sqliteTable("customer_addresses", {
  id: text("id").primaryKey(),
  userId: text("user_id")
    .notNull()
    .references(() => users.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  line1: text("line1").notNull(),
  line2: text("line2"),
  city: text("city").notNull(),
  region: text("region"),
  postalCode: text("postal_code").notNull(),
  countryCode: text("country_code").notNull(), // ISO-3166 alpha-2
  phone: text("phone"),
  isDefault: integer("is_default", { mode: "boolean" })
    .notNull()
    .default(false),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type CustomerAddress = typeof customerAddresses.$inferSelect;

// ─── Password-reset throttle (feat/password-reset) ─────────────────
// Durable counters for the "one reset email per account per 24 hours"
// limit. D1 rather than KV on purpose — see
// $lib/server/auth/reset-throttle.ts for why KV's read cache and
// cross-colo eventual consistency cannot hold this window, and why the
// claim is a single atomic INSERT ... ON CONFLICT rather than a
// read-then-write pair.
//
// `key` is a SHA-256 hex digest ("email:<hash>" or "ip:<hash>"), never a
// plaintext address: this table must not become a readable list of who
// forgot their password.

export const authResetThrottle = sqliteTable("auth_reset_throttle", {
  /** "email:<sha256hex>" or "ip:<sha256hex>" — never a plaintext value. */
  key: text("key").primaryKey(),
  /** Epoch millis of the most recent send claimed against this key. */
  lastSentAt: integer("last_sent_at").notNull(),
  /** Sends claimed inside the current window (per-IP budget uses it). */
  sendCount: integer("send_count").notNull().default(1),
});

export type AuthResetThrottle = typeof authResetThrottle.$inferSelect;

// ─── URL redirects + 404 log (SEO discovery) ─────────────
// Path-level redirects, applied by `redirectsHook` only to a public
// request that would otherwise 404 (an existing page always wins). Rows
// are written by hand in /admin/redirects, by CSV import, or
// automatically when a product, collection or page slug changes.
//
// `from_path` is normalized (leading slash, lowercase, no trailing slash,
// no query). A locale-less row also matches under every locale prefix:
// `/products/old` → `/products/new` serves `/th/products/old` →
// `/th/products/new`. See $lib/server/seo/redirects.ts.

export const redirects = sqliteTable("redirects", {
  id: text("id").primaryKey(),
  fromPath: text("from_path").notNull().unique(),
  /** A site path ("/th/sale?x=1") or an absolute http(s) URL. */
  toPath: text("to_path").notNull(),
  /** 301 (permanent) or 302 (temporary). */
  statusCode: integer("status_code").notNull().default(301),
  source: text("source", { enum: ["manual", "auto", "import"] })
    .notNull()
    .default("manual"),
  hits: integer("hits").notNull().default(0),
  lastHitAt: text("last_hit_at"),
  createdAt: text("created_at").notNull(),
  updatedAt: text("updated_at").notNull(),
});

export type RedirectRow = typeof redirects.$inferSelect;

// One counter per (UTC day, path). Path only: no query string, referrer,
// IP or user agent, so the log holds no personal data.
export const notFoundDaily = sqliteTable(
  "not_found_daily",
  {
    day: text("day").notNull(),
    path: text("path").notNull(),
    hits: integer("hits").notNull().default(1),
  },
  (t) => [
    primaryKey({ columns: [t.day, t.path] }),
    index("not_found_daily_path_idx").on(t.path),
  ],
);

// ─── Admin saved views (IndexTable v2) ─────────────────────────────
// A saved view is a named query string for one admin index (orders,
// articles, …), stored per user so it follows the operator across
// devices. `query` is the list's URL search string without `page`
// (e.g. "view=unpaid&payment=pending"); it is only ever parsed by the
// same loader that parses the address bar, never interpolated into SQL.

export const adminSavedViews = sqliteTable(
  "admin_saved_views",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    /** Which index the view belongs to, e.g. "orders". */
    resource: text("resource").notNull(),
    name: text("name").notNull(),
    query: text("query").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (table) => ({
    userResourceIdx: index("admin_saved_views_user_resource_idx").on(
      table.userId,
      table.resource,
    ),
  }),
);

export type AdminSavedView = typeof adminSavedViews.$inferSelect;
