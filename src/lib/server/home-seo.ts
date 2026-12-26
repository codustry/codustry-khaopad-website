/**
 * Deployment home SEO overrides — the SEO half of `setHomeLoader`.
 *
 * The engine home load owns `seo` (title = settings.siteName, no description
 * so the layout falls back to Paraglide `site_description`). A CMS-driven home
 * needs its own meta description / OG image. Rather than a second registry,
 * the home loader may return a RESERVED key:
 *
 *   setHomeLoader(async (ctx) => ({
 *     home,                                   // -> data.deployment.home
 *     seoOverrides: { description: home.metaDescription, image: home.ogImage },
 *   }));
 *
 * `seoOverrides` is stripped from `data.deployment` and merged over the engine
 * seo by `mergeHomeSeo`. Merge rules (deliberate, not a spread):
 *
 * - Overridable: `title`, `description`, `image`, `ogType`, `jsonLd`.
 * - `title` / `description` / `image`: a non-empty string replaces the engine
 *   value; empty / non-string values are ignored (never blank a tag).
 * - `jsonLd`: APPENDED after the engine's entries (WebSite stays).
 * - Everything else — `canonical`, `alternates`, `locale`, `robots`, … — is
 *   engine-owned and silently ignored, so a deployment cannot break hreflang.
 */
import type { PageSeo } from "$lib/seo";

export const HOME_SEO_OVERRIDE_KEY = "seoOverrides";

export type HomeSeoOverrides = Partial<
  Pick<PageSeo, "title" | "description" | "image" | "ogType" | "jsonLd">
>;

const OG_TYPES = ["website", "article", "product"] as const;

const nonEmpty = (v: unknown): v is string =>
  typeof v === "string" && v.trim() !== "";

/** Split the reserved key off a loader result. */
export const splitHomeSeoOverrides = (
  result: Record<string, unknown> | null | undefined,
): {
  rest: Record<string, unknown> | null | undefined;
  overrides?: unknown;
} => {
  if (
    !result ||
    typeof result !== "object" ||
    !(HOME_SEO_OVERRIDE_KEY in result)
  )
    return { rest: result };
  const { [HOME_SEO_OVERRIDE_KEY]: overrides, ...rest } = result;
  return { rest, overrides };
};

/** Merge deployment overrides over the engine home seo. Pure. */
export const mergeHomeSeo = (engine: PageSeo, overrides: unknown): PageSeo => {
  if (!overrides || typeof overrides !== "object") return engine;
  const o = overrides as Record<string, unknown>;
  const out: PageSeo = { ...engine };
  if (nonEmpty(o.title)) out.title = o.title;
  if (nonEmpty(o.description)) out.description = o.description;
  if (nonEmpty(o.image)) out.image = o.image;
  if (OG_TYPES.includes(o.ogType as (typeof OG_TYPES)[number]))
    out.ogType = o.ogType as PageSeo["ogType"];
  if (Array.isArray(o.jsonLd)) {
    const extra = o.jsonLd.filter(
      (x): x is Record<string, unknown> =>
        !!x && typeof x === "object" && !Array.isArray(x),
    );
    if (extra.length) out.jsonLd = [...(engine.jsonLd ?? []), ...extra];
  }
  return out;
};
