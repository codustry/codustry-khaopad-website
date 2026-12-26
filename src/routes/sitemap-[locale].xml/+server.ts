import { error } from "@sveltejs/kit";
import { resolveOrigin } from "$lib/seo";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import type { Locale } from "$lib/server/content/types";
import { buildLocaleSitemap } from "$lib/server/sitemap/build";
import { parseSitemapParam, renderUrlset } from "$lib/server/sitemap/render";
import "$lib/server/deployment-entry";
import type { RequestHandler } from "./$types";

/**
 * GET /sitemap-en.xml | /sitemap-th.xml | /sitemap-en-2.xml …
 *
 * Per-locale child sitemap; see $lib/server/sitemap/build.ts for what
 * each page lists. Every entry carries `xhtml:link rel="alternate"`
 * siblings for the locales that have the content, and `image:image`
 * entries for cover / featured images. Pages past the last one 404.
 */
export const GET: RequestHandler = async ({
  params,
  url,
  locals,
  platform,
}) => {
  const parsed = parseSitemapParam(params.locale, SUPPORTED_LOCALES);
  if (!parsed) throw error(404, "Unknown sitemap");

  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const entries = await buildLocaleSitemap(
    {
      locale: parsed.locale as Locale,
      locales: SUPPORTED_LOCALES,
      origin,
      locals,
      platform,
    },
    parsed.page,
  );
  if (!entries) throw error(404, "Unknown sitemap page");

  return new Response(renderUrlset(origin, entries), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
    },
  });
};
