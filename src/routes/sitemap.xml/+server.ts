import { resolveOrigin } from "$lib/seo";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import { sitemapPageCount } from "$lib/server/sitemap/build";
import {
  renderSitemapIndex,
  sitemapFileName,
} from "$lib/server/sitemap/render";
import type { RequestHandler } from "./$types";

/**
 * GET /sitemap.xml
 *
 * Sitemap index: one child sitemap per locale, plus `sitemap-{locale}-{n}`
 * pages when the locale has more products or articles than one page
 * holds (PAGE_SIZE in $lib/server/sitemap/build.ts).
 */
export const GET: RequestHandler = async ({ url, platform, locals }) => {
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);

  const counts = await Promise.all(
    SUPPORTED_LOCALES.map((locale) =>
      sitemapPageCount({
        locale,
        locales: SUPPORTED_LOCALES,
        origin,
        locals,
        platform,
      }),
    ),
  );
  const items = SUPPORTED_LOCALES.flatMap((locale, i) =>
    Array.from({ length: counts[i] }, (_, n) => ({
      loc: `${origin}/${sitemapFileName(locale, n + 1)}`,
    })),
  );

  return new Response(renderSitemapIndex(items), {
    headers: {
      "Content-Type": "application/xml; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
    },
  });
};
