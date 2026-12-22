import { error } from "@sveltejs/kit";
import type { PageServerLoad } from "./$types";
import { SUPPORTED_LOCALES } from "$lib/i18n";
import type { Locale } from "$lib/server/content/types";
import { canonicalUrl, resolveOrigin, type PageSeo } from "$lib/seo";
import { termsOfService } from "$lib/marketing/legal";

export const load: PageServerLoad = async ({
  params,
  url,
  locals,
  platform,
}) => {
  if (!SUPPORTED_LOCALES.includes(params.locale as Locale)) {
    error(404, "Not found");
  }
  const locale = params.locale as Locale;
  const settings = await locals.content.getSettings().catch(() => null);
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const canonical = canonicalUrl(origin, `/${locale}/terms-of-service`);
  const alternates: Partial<Record<Locale, string>> = {};
  for (const l of SUPPORTED_LOCALES) {
    alternates[l] = canonicalUrl(origin, `/${l}/terms-of-service`);
  }
  const doc = termsOfService(locale);
  const siteName = settings?.siteName ?? "Codustry";
  const seo: PageSeo = {
    title: `${doc.title} — ${siteName}`,
    description: doc.seoDescription,
    canonical,
    locale,
    alternates,
    ogType: "website",
  };
  return { locale, seo };
};
