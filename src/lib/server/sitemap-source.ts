/**
 * Deployment sitemap source — extra URLs for the per-locale child sitemaps.
 *
 * The engine's `/sitemap-{locale}.xml` lists engine content only (articles,
 * pages, products). A deployment that adds its own routes — e.g.
 * `/{locale}/brands/[slug]` backed by registry collections — registers one
 * function here and its URLs are appended, without editing engine routes.
 *
 * Registered from a `.server.ts` file, same as `setHomeLoader`:
 * `src/lib/deployment/sitemap-source.server.ts` is picked up by
 * `./deployment-entry.ts`.
 *
 * SEMANTICS
 *
 * - Called once per child sitemap request (`/sitemap-{locale}.xml`), with that
 *   locale. The route's existing `Cache-Control` (5 min browser, 1 h edge)
 *   applies to the whole document, deployment entries included.
 * - `path` is site-relative (`/en/brands/acme`) and becomes an absolute URL
 *   from `origin`. Entries whose `path` does not start with `/` are dropped.
 * - `alternates` maps locale -> path (or an absolute http(s) URL), rendered as
 *   `xhtml:link rel="alternate" hreflang` exactly like engine articles.
 * - A throwing/rejecting source (or a non-array result) is logged and yields no
 *   deployment entries; the engine sitemap is still served.
 * - No source registered: zero behaviour change.
 *
 * `var`, deliberately — see `home-loader.ts` (TDZ under bundler hoisting).
 */
import type { Locale } from "$lib/server/content/types";

export type SitemapChangefreq =
  "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";

export type SitemapSourceEntry = {
  /** Site-relative path, e.g. `/en/brands/acme`. */
  path: string;
  /** ISO date/datetime. Omitted from the XML when absent. */
  lastmod?: string;
  changefreq?: SitemapChangefreq;
  /** 0.0 – 1.0 */
  priority?: number;
  /** hreflang siblings: locale -> path (or absolute URL). */
  alternates?: Partial<Record<Locale, string>>;
};

export type SitemapSourceContext = {
  locale: Locale;
  /** Absolute site origin (honours PUBLIC_SITE_URL). */
  origin: string;
  platform: App.Platform | undefined;
  /** Request locals — `locals.content` is the engine content provider. */
  locals: App.Locals;
};

export type SitemapSource = (
  ctx: SitemapSourceContext,
) => Promise<SitemapSourceEntry[]> | SitemapSourceEntry[];

// eslint-disable-next-line no-var
var _sitemapSource: SitemapSource | undefined;

/** Register the deployment sitemap source. A later call replaces the earlier. */
export const setSitemapSource = (source: SitemapSource): void => {
  _sitemapSource = source;
};

/** Read the registered source, if any. */
export const getSitemapSource = (): SitemapSource | undefined => _sitemapSource;

/**
 * Run the registered source. Returns `[]` when none is registered or when it
 * failed. Never throws.
 */
export const runSitemapSource = async (
  ctx: SitemapSourceContext,
): Promise<SitemapSourceEntry[]> => {
  const source = _sitemapSource;
  if (!source) return [];
  try {
    const result = await source(ctx);
    if (!Array.isArray(result)) {
      console.error("[sitemap-source] source did not return an array");
      return [];
    }
    return result.filter(
      (e): e is SitemapSourceEntry =>
        !!e && typeof e.path === "string" && e.path.startsWith("/"),
    );
  } catch (err) {
    console.error("[sitemap-source] deployment sitemap source failed", err);
    return [];
  }
};

/** Test seam. Not for application code. */
export const __resetSitemapSourceForTests = (): void => {
  _sitemapSource = undefined;
};
