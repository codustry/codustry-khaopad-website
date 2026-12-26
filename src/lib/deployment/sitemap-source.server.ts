/**
 * codustry.com sitemap additions (theme contract: sitemap source).
 *
 * /work, /about and /careers are code routes owned by this deployment, so
 * the engine's sitemap builder does not know about them. Before v5.0 they
 * were patched into src/routes/sitemap-[locale].xml; the engine now offers
 * this seam instead, so no engine file has to be edited.
 */
import { SUPPORTED_LOCALES } from "$lib/i18n";
import { setSitemapSource } from "$lib/server/sitemap-source";

const CODE_ROUTES = ["/work", "/about", "/careers"] as const;

setSitemapSource(({ locale }) => {
  const lastmod = new Date().toISOString();
  return CODE_ROUTES.map((route) => ({
    path: `/${locale}${route}`,
    lastmod,
    alternates: Object.fromEntries(
      SUPPORTED_LOCALES.map((l) => [l, `/${l}${route}`]),
    ),
  }));
});
