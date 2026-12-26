/**
 * Gathers the live data behind `/agents.md` and `/llms.txt`. Every source
 * is best-effort: a site without the shop tables, or a D1 hiccup on one
 * query, still gets a useful document.
 */
import * as m from "$lib/paraglide/messages";
import { LOCALE_NAMES, SUPPORTED_LOCALES, DEFAULT_LOCALE } from "$lib/i18n";
import { loadActiveCollections } from "$lib/server/shop/browse";
import type { Locale } from "$lib/server/content/types";
import { isPluginEnabled } from "$lib/plugins/optional";
import { requestSettings } from "$lib/server/plugins/enabled";
import {
  AGENTS_MD_OVERRIDE_KEY,
  buildAgentsMd,
  normalizeAgentsOverride,
  type AgentsLocaleSection,
} from "./agents-md";

/** Collections listed per locale (most products first). */
const MAX_COLLECTIONS = 12;
/** Non-policy pages listed per locale. */
const MAX_PAGES = 20;

async function safe<T>(work: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await work();
  } catch {
    return fallback;
  }
}

async function countActiveProducts(d1: D1Database): Promise<number> {
  const row = await d1
    .prepare(`SELECT count(*) AS n FROM shop_products WHERE status = 'active'`)
    .first<{ n: number }>();
  return Number(row?.n ?? 0);
}

export async function generateAgentsMd(ctx: {
  locals: App.Locals;
  platform: App.Platform | undefined;
  origin: string;
}): Promise<string> {
  const content = ctx.locals.content;
  const d1 = ctx.platform?.env?.DB;
  const settings = await requestSettings(ctx.locals);
  const defaultLocale = (settings?.defaultLocale ?? DEFAULT_LOCALE) as Locale;
  // Shop plugin off: no product feed, API or collections are advertised
  // (those routes 404), and the shop tables are not queried.
  const shopD1 = isPluginEnabled("shop", settings?.enabledPlugins ?? [])
    ? d1
    : undefined;

  const [products, collections, pages, articles] = await Promise.all([
    shopD1 ? safe(() => countActiveProducts(shopD1), 0) : 0,
    shopD1 ? safe(() => loadActiveCollections(shopD1), []) : [],
    safe(
      () => content.listPages({ status: "published", onlyPublished: true }),
      [],
    ),
    Promise.all(
      SUPPORTED_LOCALES.map((locale) =>
        safe(
          async () =>
            (
              await content.listArticles({
                status: "published",
                onlyPublished: true,
                locale,
                page: 1,
                limit: 1,
              })
            ).total ?? 0,
          0,
        ),
      ),
    ),
  ]);
  const hasShop = products > 0;

  const topCollections = [...collections]
    .filter((c) => c.productCount > 0)
    .sort(
      (a, b) => b.productCount - a.productCount || a.slug.localeCompare(b.slug),
    )
    .slice(0, MAX_COLLECTIONS);

  const sections: AgentsLocaleSection[] = SUPPORTED_LOCALES.map((locale, i) => {
    const localized = pages.filter((p) => p.localizations[locale]);
    return {
      locale,
      name: LOCALE_NAMES[locale] ?? locale,
      hasBlog: articles[i] > 0,
      hasShop,
      collections: topCollections
        .filter((c) => c.titles[locale])
        .map((c) => ({
          slug: c.slug,
          title: c.titles[locale],
          productCount: c.productCount,
        })),
      pages: [
        ...localized
          .filter((p) => p.template === "legal")
          .map((p) => ({
            slug: p.slug,
            title: p.localizations[locale]!.title,
            legal: true,
          })),
        ...localized
          .filter((p) => p.template !== "legal")
          .slice(0, MAX_PAGES)
          .map((p) => ({
            slug: p.slug,
            title: p.localizations[locale]!.title,
            legal: false,
          })),
      ],
    };
  });

  const subtitle = settings?.homepageHeroSubtitle?.[defaultLocale];
  return buildAgentsMd({
    siteName:
      settings?.siteName?.trim() || m.site_name({}, { locale: defaultLocale }),
    description:
      subtitle?.trim() || m.site_description({}, { locale: defaultLocale }),
    origin: ctx.origin,
    hasShop,
    sections,
  });
}

/** The override when one is saved, else the generated document. */
export async function resolveAgentsMd(ctx: {
  locals: App.Locals;
  platform: App.Platform | undefined;
  origin: string;
}): Promise<string> {
  const settings = await requestSettings(ctx.locals);
  const override = normalizeAgentsOverride(settings?.[AGENTS_MD_OVERRIDE_KEY]);
  return override ? `${override}\n` : generateAgentsMd(ctx);
}
