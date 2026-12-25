/**
 * `/agents.md` and `/llms.txt`: a plain-Markdown map of the site for AI
 * agents and assistants. `/llms.txt` serves the same document, following
 * the llms.txt proposal (an H1 title, a `>` summary, then link lists).
 *
 * Generated from live data (site name and description, shop collections,
 * published pages, feeds) with one section per locale. An admin override
 * in Settings → Search & AI replaces the generated text verbatim.
 */

/** Settings key holding the override (empty / absent = generated). */
export const AGENTS_MD_OVERRIDE_KEY = "seo.agentsMd";
export const MAX_AGENTS_MD_LENGTH = 20_000;

/**
 * utm_source on the feed links listed here, so product and article
 * links an agent reads from those feeds are attributed to it in the
 * visitor-sources report (see feed-utm.ts).
 */
export const AGENT_FEED_UTM_SOURCE = "ai_agent";

export type AgentsLocaleSection = {
  locale: string;
  /** Display name of the language, e.g. "ไทย". */
  name: string;
  hasBlog: boolean;
  hasShop: boolean;
  collections: Array<{ slug: string; title: string; productCount: number }>;
  pages: Array<{ slug: string; title: string; legal: boolean }>;
};

export type AgentsMdInput = {
  siteName: string;
  description: string;
  origin: string;
  hasShop: boolean;
  sections: AgentsLocaleSection[];
};

/** Collapse whitespace and drop Markdown link syntax from a label. */
function label(text: string): string {
  return text.replace(/\s+/g, " ").replace(/[[\]]/g, "").trim();
}

export function buildAgentsMd(input: AgentsMdInput): string {
  const o = input.origin;
  const out: string[] = [
    `# ${label(input.siteName)}`,
    "",
    `> ${label(input.description)}`,
    "",
    `This file describes ${label(input.siteName)} for AI agents and assistants. It is generated from the site's live content; ${o}/llms.txt serves the same text.`,
    "",
    "## Discovery",
    "",
    `- [Sitemap](${o}/sitemap.xml): every public page, per language`,
    `- [robots.txt](${o}/robots.txt): crawl rules`,
  ];
  if (input.hasShop) {
    out.push(
      `- [Product feed](${o}/feeds/google-merchant.xml?utm_source=${AGENT_FEED_UTM_SOURCE}): Google Merchant XML with prices and availability`,
      `- [Products API](${o}/api/public/shop/products): JSON list of active products`,
    );
  }

  for (const s of input.sections) {
    const base = `${o}/${s.locale}`;
    out.push("", `## ${label(s.name)} (${s.locale})`, "");
    out.push(`- [Home](${base})`);
    if (s.hasShop) {
      out.push(`- [All products](${base}/products)`);
      out.push(`- [Search](${base}/search?q=): add a query after \`q=\``);
    }
    if (s.hasBlog) {
      out.push(`- [Blog](${base}/blog)`);
      out.push(
        `- [RSS feed](${o}/feed-${s.locale}.xml?utm_source=${AGENT_FEED_UTM_SOURCE})`,
      );
    }
    if (s.collections.length > 0) {
      out.push("", "### Collections", "");
      for (const c of s.collections) {
        out.push(
          `- [${label(c.title)}](${base}/collections/${c.slug}): ${c.productCount} products`,
        );
      }
    }
    const legal = s.pages.filter((p) => p.legal);
    const other = s.pages.filter((p) => !p.legal);
    if (legal.length > 0) {
      out.push("", "### Policies", "");
      for (const p of legal)
        out.push(`- [${label(p.title)}](${base}/${p.slug})`);
    }
    if (other.length > 0) {
      out.push("", "### Pages", "");
      for (const p of other)
        out.push(`- [${label(p.title)}](${base}/${p.slug})`);
    }
  }
  return `${out.join("\n")}\n`;
}

/** Normalize a stored override: CRLF → LF, trimmed, length-capped. */
export function normalizeAgentsOverride(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\r\n?/g, "\n").trim();
  return text ? text.slice(0, MAX_AGENTS_MD_LENGTH) : null;
}
