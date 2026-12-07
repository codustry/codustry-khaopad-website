import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import type { Locale } from "$lib/server/content/types";
import {
  canonicalUrl,
  resolveOrigin,
  websiteJsonLd,
  type PageSeo,
} from "$lib/seo";
import { trackView } from "$lib/server/analytics";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";

export const load: PageServerLoad = async ({
  params,
  url,
  locals,
  cookies,
  platform,
}) => {
  if (!SUPPORTED_LOCALES.includes(params.locale as Locale)) {
    error(404, "Not found");
  }
  const locale = params.locale as Locale;
  const settings = await locals.content.getSettings().catch(() => null);
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const canonical = canonicalUrl(origin, `/${locale}`);
  const alternates: Partial<Record<Locale, string>> = {};
  for (const l of SUPPORTED_LOCALES) {
    alternates[l] = canonicalUrl(origin, `/${l}`);
  }

  const siteName = settings?.siteName ?? "Codustry";
  // "Codustry" alone means nothing to a first-time searcher, so the
  // homepage <title> carries the positioning too — the pattern every
  // peer uses (Stereolabs, REDBLU, Tailscale). `siteName` stays clean
  // for og:site_name and the RSS channel, where the bare brand is right.
  const seo: PageSeo = {
    title:
      locale === "th"
        ? `${siteName} — AI House สำหรับโรงงานและสายการผลิต`
        : `${siteName} — AI House for factories and production lines`,
    canonical,
    locale,
    alternates,
    ogType: "website",
    jsonLd: [
      websiteJsonLd({
        url: canonical,
        name: siteName,
        searchUrl: `${origin}/${locale}/blog?q={search_term_string}`,
      }),
    ],
  };

  if (platform?.env?.DB) {
    const consent = parseConsent(cookies.get(CONSENT_COOKIE));
    void trackView(
      platform.env.DB,
      { path: url.pathname, kind: "home" },
      consent,
    );
  }

  // v3.17 (D6): operator-configurable hero copy per locale. Missing
  // locale falls back to en; null tells the page to use its Paraglide
  // defaults (site_name / site_description).
  const heroTitle = settings?.homepageHeroTitle as
    | Partial<Record<Locale, string>>
    | undefined;
  const heroSubtitle = settings?.homepageHeroSubtitle as
    | Partial<Record<Locale, string>>
    | undefined;

  return {
    locale,
    seo,
    hero: {
      title: heroTitle?.[locale] ?? heroTitle?.en ?? null,
      subtitle: heroSubtitle?.[locale] ?? heroSubtitle?.en ?? null,
    },
  };
};
