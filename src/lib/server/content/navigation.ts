import { SUPPORTED_LOCALES } from "$lib/i18n";
import { safeNavUrl } from "$lib/safe-url";
import type {
  ContentProvider,
  Locale,
  NavigationItemRecord,
  NavigationMenuRecord,
} from "./types";

/**
 * First path segments that are NOT locale-prefixed pages: engine API and
 * admin, and feed routes. Everything else the public site serves lives
 * under `/[locale]/` (unprefixed `/cart`, `/checkout`, `/lookup`, `/order`
 * are only redirect stubs to the localized page).
 */
const UNLOCALIZED_SEGMENTS = new Set(["api", "admin", "feeds", ".well-known"]);

/** A last path segment with a file extension: `/sitemap.xml`, `/files/a.pdf`. */
const FILE_LIKE = /\.[a-z0-9]{1,8}$/i;

/**
 * Locale-prefix a custom navigation URL that is a bare site path.
 *
 * One navigation row serves every locale, so editors store `/products`,
 * not `/en/products`; the prefix is applied here, at render, for the
 * locale being rendered (#200). Unchanged:
 * - absolute URLs (`https:`, `mailto:`, `tel:`), `#fragment` and `?query`;
 * - paths that already start with a supported locale (`/th/about`);
 * - engine paths outside `/[locale]/` (`/api/…`, `/admin/…`, `/feeds/…`)
 *   and file-like paths (`/sitemap.xml`, `/files/brochure.pdf`).
 *
 * `url` must already have passed {@link safeNavUrl}.
 */
export function localizeNavUrl(
  url: string,
  locale: Locale,
  supported: readonly string[] = SUPPORTED_LOCALES,
): string {
  if (!url.startsWith("/")) return url;
  const cut = url.search(/[?#]/);
  const path = cut === -1 ? url : url.slice(0, cut);
  const rest = cut === -1 ? "" : url.slice(cut);
  const segments = path.split("/").filter(Boolean);
  const first = segments[0] ?? "";
  if (supported.includes(first)) return url;
  if (UNLOCALIZED_SEGMENTS.has(first.toLowerCase())) return url;
  if (FILE_LIKE.test(segments[segments.length - 1] ?? "")) return url;
  // `/` → `/en`, `/about` → `/en/about` (trailing slash kept as written).
  return `/${locale}${path === "/" ? "" : path}${rest}`;
}

/**
 * Resolve a `NavigationItemRecord`'s target into a public URL for
 * the given locale. Pure function — does no I/O. Caller must already
 * have the article/page/category/tag slugs handy if it wants nice
 * URLs; we accept lookup maps so the caller does it once per request.
 */
export function navItemHref(
  item: NavigationItemRecord,
  locale: Locale,
  lookup: {
    pageSlugById: Map<string, string>;
    articleSlugById: Map<string, string>;
    categorySlugById: Map<string, string>;
    tagSlugById: Map<string, string>;
  },
): string {
  switch (item.kind) {
    case "custom": {
      // Re-checked on render: a row stored before save-time validation
      // existed must not emit a `javascript:` (or similar) href.
      const safe = safeNavUrl(item.customUrl);
      return safe ? localizeNavUrl(safe, locale) : "#";
    }
    case "page": {
      const slug = item.targetId
        ? lookup.pageSlugById.get(item.targetId)
        : undefined;
      return slug ? `/${locale}/${slug}` : "#";
    }
    case "article": {
      const slug = item.targetId
        ? lookup.articleSlugById.get(item.targetId)
        : undefined;
      return slug ? `/${locale}/blog/${slug}` : "#";
    }
    case "category": {
      const slug = item.targetId
        ? lookup.categorySlugById.get(item.targetId)
        : undefined;
      return slug ? `/${locale}/blog?category=${slug}` : "#";
    }
    case "tag": {
      const slug = item.targetId
        ? lookup.tagSlugById.get(item.targetId)
        : undefined;
      return slug ? `/${locale}/blog?tag=${slug}` : "#";
    }
    default:
      // Unknown kind (bad row): a dead link rather than `undefined`.
      return "#";
  }
}

/**
 * Pre-fetch the menus needed by the public layout, plus the slug
 * lookup tables a renderer needs to turn `NavigationItemRecord` →
 * URL. Single helper so loaders don't repeat themselves. Best-effort
 * (errors are logged and return empty data so a misconfigured site still
 * serves pages).
 */
export async function loadNavigation(
  content: ContentProvider,
  keys: string[],
): Promise<{
  menus: Record<string, NavigationMenuRecord | null>;
  pageSlugById: Map<string, string>;
  articleSlugById: Map<string, string>;
  categorySlugById: Map<string, string>;
  tagSlugById: Map<string, string>;
}> {
  try {
    const allMenus = await content.listMenus();
    const menus: Record<string, NavigationMenuRecord | null> = {};
    for (const k of keys) {
      menus[k] = allMenus.find((m) => m.key === k) ?? null;
    }

    // Build slug lookups from the published surface only.
    const [pages, articleResult, categories, tags] = await Promise.all([
      content.listPages({ status: "published", onlyPublished: true }),
      content.listArticles({
        status: "published",
        onlyPublished: true,
        limit: 200,
      }),
      content.listCategories(),
      content.listTags(),
    ]);

    return {
      menus,
      pageSlugById: new Map(pages.map((p) => [p.id, p.slug])),
      articleSlugById: new Map(articleResult.items.map((a) => [a.id, a.slug])),
      categorySlugById: new Map(categories.map((c) => [c.id, c.slug])),
      tagSlugById: new Map(tags.map((t) => [t.id, t.slug])),
    };
  } catch (err) {
    // Degrade to "no menus" so the page still renders, but say so: an
    // empty menu and a failed query look identical to the theme, which is
    // why a theme must keep a code fallback (see `resolveNav` in
    // `$lib/components/www/chrome`).
    console.error("[navigation] loading menus failed:", err);
    return {
      menus: {},
      pageSlugById: new Map(),
      articleSlugById: new Map(),
      categorySlugById: new Map(),
      tagSlugById: new Map(),
    };
  }
}
