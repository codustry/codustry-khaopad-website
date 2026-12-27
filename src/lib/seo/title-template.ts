/**
 * Site title template (Settings), applied to resource pages: products,
 * collections, articles and pages. Dependency-free so the settings form
 * can preview it client-side.
 */

/**
 * Apply the site title template (Settings → SEO), e.g.
 * `"{title} | {site}"`. A blank template, or one without `{title}`,
 * returns the title unchanged. When the title already equals the site
 * name, the template is skipped so a page never reads "Shop | Shop".
 */
export function applyTitleTemplate(
  title: string,
  opts: { template?: string | null; siteName?: string | null },
): string {
  const template = opts.template?.trim();
  if (!template || !template.includes("{title}")) return title;
  const site = opts.siteName?.trim() ?? "";
  if (site && title.trim() === site) return title;
  return template
    .replaceAll("{title}", title)
    .replaceAll("{site}", site)
    .replace(/\s+/g, " ")
    .trim();
}

/** Validate a title template from the settings form. Null = valid. */
export function titleTemplateError(template: string): string | null {
  if (!template) return null;
  if (template.length > 120) return "too_long";
  if (!template.includes("{title}")) return "missing_title";
  return null;
}

/**
 * Title for a listing page (products, collections, blog, search): the
 * site's title template when set, otherwise "<page> — <site>". Page name
 * first, like every detail page, instead of the site name first
 * (v5.1 SF-14).
 */
export function listingPageTitle(
  title: string,
  opts: { template?: string | null; siteName?: string | null },
): string {
  const site = opts.siteName?.trim() ?? "";
  const templated = applyTitleTemplate(title, opts);
  if (templated !== title || !site) return templated;
  return `${title} — ${site}`;
}
