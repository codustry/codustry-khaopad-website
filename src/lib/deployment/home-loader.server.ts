/**
 * codustry.com home loader (theme contract: home data loader).
 *
 * "Codustry" alone means nothing to a first-time searcher, so the homepage
 * <title> carries the positioning too — the pattern every peer uses
 * (Stereolabs, REDBLU, Tailscale). `siteName` stays clean for og:site_name
 * and the RSS channel, where the bare brand is right.
 *
 * Before v5.0 this was patched into the engine home load; the engine now
 * merges a loader's reserved `seoOverrides` key over its own seo instead.
 */
import { setHomeLoader } from "$lib/server/home-loader";

setHomeLoader(async ({ locale, locals }) => {
  const settings = await locals.content.getSettings().catch(() => null);
  const siteName = settings?.siteName ?? "Codustry";
  return {
    seoOverrides: {
      title:
        locale === "th"
          ? `${siteName} — ทีมเล็ก ๆ ที่สร้างเทคโนโลยีระดับใหญ่`
          : `${siteName} — A small team building big technology`,
    },
  };
});
