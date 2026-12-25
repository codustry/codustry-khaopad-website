/**
 * Sitemap XML rendering (pure, no I/O).
 *
 * One entry shape for every source (engine content, shop, deployment
 * `setSitemapSource` URLs), rendered with:
 *   - `xhtml:link rel="alternate" hreflang` siblings, only for locales
 *     that actually have the content;
 *   - `image:image` entries (Google image sitemap extension) for cover
 *     and featured images.
 */
import { escapeXml } from "$lib/server/xml";

export type SitemapAlternate = { locale: string; path: string };

export type SitemapEntry = {
  /** Site-relative path (`/en/blog/x`) or an absolute http(s) URL. */
  path: string;
  /** ISO date/datetime. Omitted when unknown (never "now"). */
  lastmod?: string | null;
  changefreq?: string;
  priority?: number;
  alternates?: SitemapAlternate[];
  /** Absolute or site-relative image URLs. */
  images?: string[];
};

/** Largest ISO timestamp in the list, or null when there is none. */
export function maxIso(
  values: ReadonlyArray<string | null | undefined>,
): string | null {
  let best: string | null = null;
  for (const v of values) {
    if (v && (best === null || v > best)) best = v;
  }
  return best;
}

function absolute(origin: string, path: string): string {
  return /^https?:\/\//.test(path) ? path : `${origin}${path}`;
}

function renderEntry(origin: string, e: SitemapEntry): string {
  const lines = [
    `  <url>`,
    `    <loc>${escapeXml(absolute(origin, e.path))}</loc>`,
  ];
  if (e.lastmod) lines.push(`    <lastmod>${escapeXml(e.lastmod)}</lastmod>`);
  if (e.changefreq)
    lines.push(`    <changefreq>${escapeXml(e.changefreq)}</changefreq>`);
  if (typeof e.priority === "number")
    lines.push(`    <priority>${e.priority}</priority>`);
  for (const a of e.alternates ?? []) {
    lines.push(
      `    <xhtml:link rel="alternate" hreflang="${escapeXml(a.locale)}" href="${escapeXml(absolute(origin, a.path))}" />`,
    );
  }
  for (const img of e.images ?? []) {
    lines.push(
      `    <image:image><image:loc>${escapeXml(absolute(origin, img))}</image:loc></image:image>`,
    );
  }
  lines.push(`  </url>`);
  return lines.join("\n");
}

export function renderUrlset(
  origin: string,
  entries: readonly SitemapEntry[],
): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset
  xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
  xmlns:xhtml="http://www.w3.org/1999/xhtml"
  xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${entries.map((e) => renderEntry(origin, e)).join("\n")}
</urlset>
`;
}

export function renderSitemapIndex(
  items: ReadonlyArray<{ loc: string; lastmod?: string | null }>,
): string {
  const body = items
    .map(
      (i) =>
        `  <sitemap><loc>${escapeXml(i.loc)}</loc>${i.lastmod ? `<lastmod>${escapeXml(i.lastmod)}</lastmod>` : ""}</sitemap>`,
    )
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${body}
</sitemapindex>
`;
}

/**
 * Parse the `[locale]` route param of `/sitemap-[locale].xml`:
 * `en` is page 1, `en-2` is page 2. Returns null for an unknown locale
 * or a malformed page number.
 */
export function parseSitemapParam(
  param: string,
  locales: readonly string[],
): { locale: string; page: number } | null {
  if (locales.includes(param)) return { locale: param, page: 1 };
  const m = /^(.+)-([1-9]\d{0,4})$/.exec(param);
  if (!m || !locales.includes(m[1])) return null;
  const page = Number(m[2]);
  // `en-1` is not a second name for `en`: one URL per document.
  if (page < 2) return null;
  return { locale: m[1], page };
}

/** File name of a child sitemap page. */
export function sitemapFileName(locale: string, page: number): string {
  return page <= 1 ? `sitemap-${locale}.xml` : `sitemap-${locale}-${page}.xml`;
}
