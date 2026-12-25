/**
 * robots.txt composition: the engine's generated base, AI-crawler rules
 * chosen in /admin/settings/seo, and the operator's own extra lines.
 *
 * Non-production workers ignore all of it and keep `Disallow: /` (#145):
 * a settings row must never be able to open a preview to crawlers.
 */

/** Settings keys (site_settings). */
export const ROBOTS_BLOCKED_BOTS_KEY = "seo.robotsBlockedBots";
export const ROBOTS_CUSTOM_KEY = "seo.robotsCustom";

export type AiCrawlerPurpose = "training" | "search";

export type AiCrawler = {
  /** The exact User-agent token the crawler honours. */
  token: string;
  operator: string;
  purpose: AiCrawlerPurpose;
};

/**
 * AI crawlers with a published robots.txt token. `training` crawlers
 * collect model training data; `search` crawlers fetch pages to cite in
 * AI answers (blocking them removes the site from those answers).
 */
export const AI_CRAWLERS: readonly AiCrawler[] = [
  { token: "GPTBot", operator: "OpenAI", purpose: "training" },
  { token: "OAI-SearchBot", operator: "OpenAI", purpose: "search" },
  { token: "ClaudeBot", operator: "Anthropic", purpose: "training" },
  { token: "Claude-SearchBot", operator: "Anthropic", purpose: "search" },
  { token: "PerplexityBot", operator: "Perplexity", purpose: "search" },
  { token: "Google-Extended", operator: "Google", purpose: "training" },
  { token: "Applebot-Extended", operator: "Apple", purpose: "training" },
  { token: "CCBot", operator: "Common Crawl", purpose: "training" },
  { token: "Bytespider", operator: "ByteDance", purpose: "training" },
  { token: "meta-externalagent", operator: "Meta", purpose: "training" },
];

const KNOWN_TOKENS = new Set(AI_CRAWLERS.map((c) => c.token));

export type RobotsPreset = "allow_all" | "block_training" | "block_all";

/** The blocked-token set each preset button selects. */
export function presetBlockedBots(preset: RobotsPreset): string[] {
  if (preset === "allow_all") return [];
  if (preset === "block_all") return AI_CRAWLERS.map((c) => c.token);
  return AI_CRAWLERS.filter((c) => c.purpose === "training").map(
    (c) => c.token,
  );
}

/** Keep only known tokens, deduplicated, in catalogue order. */
export function normalizeBlockedBots(value: unknown): string[] {
  const list = Array.isArray(value) ? value.map(String) : [];
  const wanted = new Set(list.filter((t) => KNOWN_TOKENS.has(t)));
  return AI_CRAWLERS.map((c) => c.token).filter((t) => wanted.has(t));
}

export const MAX_CUSTOM_ROBOTS_LENGTH = 5000;

const DIRECTIVE =
  /^(user-agent|allow|disallow|crawl-delay|sitemap|host|clean-param)\s*:\s*\S/i;

export type CustomRobotsResult =
  | { ok: true; value: string }
  | {
      ok: false;
      error: "too_long" | "invalid_line" | "needs_user_agent";
      line?: number;
    };

/**
 * Validate the operator's extra robots.txt lines. Each line must be
 * blank, a `#` comment, or a known directive (`User-agent`, `Allow`,
 * `Disallow`, `Crawl-delay`, `Sitemap`, `Host`, `Clean-param`) with a
 * value. Anything else is most likely a paste mistake that a crawler
 * would silently ignore, so it is refused with its line number.
 *
 * The block is appended after the generated groups, so an `Allow` /
 * `Disallow` before any `User-agent` would silently join the group above
 * it. That is refused too (`needs_user_agent`).
 */
export function validateCustomRobots(input: string): CustomRobotsResult {
  const text = input.replace(/\r\n?/g, "\n").trim();
  if (text.length > MAX_CUSTOM_ROBOTS_LENGTH)
    return { ok: false, error: "too_long" };
  const lines = text ? text.split("\n") : [];
  let inGroup = false;
  for (const [i, raw] of lines.entries()) {
    const line = raw.trim();
    if (line === "" || line.startsWith("#")) continue;
    if (!DIRECTIVE.test(line))
      return { ok: false, error: "invalid_line", line: i + 1 };
    const field = line.split(":")[0].trim().toLowerCase();
    if (field === "user-agent") inGroup = true;
    else if (
      !inGroup &&
      ["allow", "disallow", "crawl-delay", "clean-param"].includes(field)
    ) {
      return { ok: false, error: "needs_user_agent", line: i + 1 };
    }
  }
  return { ok: true, value: lines.map((l) => l.trimEnd()).join("\n") };
}

export type RobotsInput = {
  /** WORKERS_ENV, or "unset". Only "production" opens the site. */
  workersEnv: string;
  origin: string;
  blockedBots?: readonly string[];
  custom?: string | null;
};

export function buildRobotsTxt(input: RobotsInput): string {
  if (input.workersEnv !== "production") {
    return `# Non-production environment (${input.workersEnv}) — keep this off search indexes.
User-agent: *
Disallow: /
`;
  }
  const parts = [
    `User-agent: *
Allow: /
Disallow: /admin/
Disallow: /api/`,
  ];
  const blocked = normalizeBlockedBots(input.blockedBots ?? []);
  if (blocked.length > 0) {
    parts.push(
      [
        "# AI crawlers blocked in Settings → Search & AI",
        ...blocked.map((t) => `User-agent: ${t}`),
        "Disallow: /",
      ].join("\n"),
    );
  }
  const custom = input.custom?.trim();
  if (custom)
    parts.push(`# Custom rules from Settings → Search & AI\n${custom}`);
  parts.push(`Sitemap: ${input.origin}/sitemap.xml`);
  return `${parts.join("\n\n")}\n`;
}
