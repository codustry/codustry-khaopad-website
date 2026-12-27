/**
 * Product feed routing: which file names exist and how each is served.
 *
 *   /feeds/google-merchant.xml        Google Merchant, default locale
 *   /feeds/google-merchant-th.xml     … one per supported locale
 *   /feeds/meta[-<locale>].csv|.xml   Meta (Facebook/Instagram) catalog
 *   /feeds/tiktok[-<locale>].csv      TikTok catalog
 *   /feeds/openai[-<locale>].jsonl    OpenAI product feed (discovery)
 *
 * Query parameters:
 *   country=XX       target country (ISO alpha-2, default TH) — drives
 *                    the shipping quote, tax-inclusive pricing and
 *                    OpenAI `target_countries`.
 *   utm_source=name  tag item links (see $lib/server/seo/feed-utm.ts).
 *                    Meta, TikTok and OpenAI feeds default to
 *                    `facebook`, `tiktok` and `chatgpt`; Google links
 *                    stay untagged unless asked (Google auto-tags).
 */
import { error } from "@sveltejs/kit";
import { resolveOrigin } from "$lib/seo";
import { isPluginEnabled } from "$lib/plugins/optional";
import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "$lib/i18n";
import { feedUtmSource, tagFeedLink } from "$lib/server/seo/feed-utm";
import type { Locale, SiteSettings } from "$lib/server/content/types";
import { loadFeedCatalog, type FeedCatalog } from "./catalog";
import {
  renderGoogleXml,
  renderMetaCsv,
  renderMetaXml,
  renderOpenAiJsonl,
  renderTiktokCsv,
} from "./formats";

export type FeedChannel = "google-merchant" | "meta" | "tiktok" | "openai";
export type FeedFormat = "xml" | "csv" | "jsonl";

export type FeedSpec = {
  channel: FeedChannel;
  format: FeedFormat;
  /** null = the site's default locale. */
  locale: Locale | null;
};

const FORMATS: Record<FeedChannel, FeedFormat[]> = {
  "google-merchant": ["xml"],
  meta: ["csv", "xml"],
  tiktok: ["csv"],
  openai: ["jsonl"],
};

const DEFAULT_UTM: Record<FeedChannel, string | null> = {
  "google-merchant": null,
  meta: "facebook",
  tiktok: "tiktok",
  openai: "chatgpt",
};

const NAME =
  /^(google-merchant|meta|tiktok|openai)(?:-([a-z]{2}))?\.(xml|csv|jsonl)$/;

/** Parse a feed file name, or null when it isn't one we serve. */
export function parseFeedName(name: string): FeedSpec | null {
  const m = NAME.exec(name);
  if (!m) return null;
  const channel = m[1] as FeedChannel;
  const format = m[3] as FeedFormat;
  if (!FORMATS[channel].includes(format)) return null;
  const locale = (m[2] ?? null) as Locale | null;
  if (locale && !SUPPORTED_LOCALES.includes(locale)) return null;
  return { channel, format, locale };
}

/** Uppercase ISO alpha-2 from `?country=`, default TH. */
export function feedCountry(url: URL): string {
  const raw = url.searchParams.get("country")?.trim().toUpperCase() ?? "";
  return /^[A-Z]{2}$/.test(raw) ? raw : "TH";
}

export function renderFeed(spec: FeedSpec, catalog: FeedCatalog): string {
  if (spec.channel === "google-merchant") return renderGoogleXml(catalog);
  if (spec.channel === "meta") {
    return spec.format === "xml"
      ? renderMetaXml(catalog)
      : renderMetaCsv(catalog);
  }
  if (spec.channel === "tiktok") return renderTiktokCsv(catalog);
  return renderOpenAiJsonl(catalog);
}

const CONTENT_TYPES: Record<FeedFormat, string> = {
  xml: "application/xml; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  jsonl: "application/jsonl; charset=utf-8",
};

export async function serveFeed(
  spec: FeedSpec,
  event: {
    url: URL;
    platform: App.Platform | undefined;
    locals: App.Locals;
  },
): Promise<Response> {
  const env = event.platform?.env;
  if (!env) throw error(503, "Platform not ready");

  const settings: SiteSettings | null = await event.locals.content
    .getSettings()
    .catch(() => null);
  const defaultLocale =
    settings?.defaultLocale &&
    SUPPORTED_LOCALES.includes(settings.defaultLocale)
      ? settings.defaultLocale
      : DEFAULT_LOCALE;
  // Shop plugin off: there is no catalogue to feed (product pages 404).
  if (!isPluginEnabled("shop", settings?.enabledPlugins ?? [])) {
    throw error(404, "Not found");
  }
  const locale = spec.locale ?? defaultLocale;
  const origin = resolveOrigin(event.url, env.PUBLIC_SITE_URL);

  const catalog = await loadFeedCatalog(env.DB, {
    origin,
    locale,
    country: feedCountry(event.url),
    siteName: settings?.siteName?.trim() || "Shop",
    fallbackLocale: defaultLocale,
  });

  const utm = event.url.searchParams.has("utm_source")
    ? feedUtmSource(event.url)
    : DEFAULT_UTM[spec.channel];
  if (utm) {
    for (const item of catalog.items) {
      item.link = tagFeedLink(item.link, utm, "product_feed");
    }
  }

  return new Response(renderFeed(spec, catalog), {
    headers: {
      "content-type": CONTENT_TYPES[spec.format],
      // Channels poll a few times a day; an hour at the edge is plenty.
      "cache-control": "public, max-age=3600, s-maxage=3600",
    },
  });
}
