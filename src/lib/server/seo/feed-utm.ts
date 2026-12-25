/**
 * Attribution tags for feed links.
 *
 * A feed fetched as `/feeds/google-merchant.xml?utm_source=chatgpt` (or
 * `/feed-en.xml?utm_source=perplexity`) stamps every item link with
 * `utm_source=chatgpt&utm_medium=<feed kind>`, so visits that arrive
 * through an AI shopping or answer surface show up under that source in
 * the visitor-sources report. Without the parameter, links stay clean.
 *
 * The value is lowercased and must match the same narrow charset the
 * analytics side stores (`[a-z0-9._+-]`, 64 chars at most); anything
 * else turns tagging off rather than being echoed into the feed.
 */
const TOKEN = /^[a-z0-9._+-]{1,64}$/;

export type FeedMedium = "product_feed" | "rss";

/** The validated `utm_source` of a feed request, or null. */
export function feedUtmSource(url: URL): string | null {
  const raw = url.searchParams.get("utm_source")?.trim().toLowerCase();
  return raw && TOKEN.test(raw) ? raw : null;
}

/** Add utm_source / utm_medium to a link (no-op when source is null). */
export function tagFeedLink(
  link: string,
  source: string | null,
  medium: FeedMedium,
): string {
  if (!source) return link;
  const u = new URL(link);
  u.searchParams.set("utm_source", source);
  u.searchParams.set("utm_medium", medium);
  return u.toString();
}
