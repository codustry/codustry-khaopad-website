import { describe, expect, it } from "vitest";
import {
  AI_CRAWLERS,
  buildRobotsTxt,
  normalizeBlockedBots,
  presetBlockedBots,
  validateCustomRobots,
} from "./robots";
import { buildAgentsMd, normalizeAgentsOverride } from "./agents-md";
import { feedUtmSource, tagFeedLink } from "./feed-utm";

const O = "https://shop.example";

describe("buildRobotsTxt", () => {
  it("keeps non-production closed whatever the settings say", () => {
    const txt = buildRobotsTxt({
      workersEnv: "staging",
      origin: O,
      blockedBots: [],
      custom: "User-agent: *\nAllow: /",
    });
    expect(txt).toContain("Disallow: /\n");
    expect(txt).not.toContain("Allow: /");
    expect(txt).not.toContain("Sitemap:");
  });

  it("production: base, AI block group, custom lines, sitemap last", () => {
    const txt = buildRobotsTxt({
      workersEnv: "production",
      origin: O,
      blockedBots: ["CCBot", "GPTBot", "NotABot"],
      custom: "User-agent: Bingbot\nCrawl-delay: 5",
    });
    expect(txt).toBe(`User-agent: *
Allow: /
Disallow: /admin/
Disallow: /api/

# AI crawlers blocked in Settings → Search & AI
User-agent: GPTBot
User-agent: CCBot
Disallow: /

# Custom rules from Settings → Search & AI
User-agent: Bingbot
Crawl-delay: 5

Sitemap: ${O}/sitemap.xml
`);
  });

  it("production with nothing configured is the classic file", () => {
    expect(buildRobotsTxt({ workersEnv: "production", origin: O })).toBe(
      `User-agent: *\nAllow: /\nDisallow: /admin/\nDisallow: /api/\n\nSitemap: ${O}/sitemap.xml\n`,
    );
  });
});

describe("presets and normalization", () => {
  it("block_training keeps AI search crawlers allowed", () => {
    const blocked = presetBlockedBots("block_training");
    expect(blocked).toContain("GPTBot");
    expect(blocked).toContain("Google-Extended");
    expect(blocked).not.toContain("OAI-SearchBot");
    expect(blocked).not.toContain("PerplexityBot");
    expect(presetBlockedBots("block_all")).toHaveLength(AI_CRAWLERS.length);
    expect(presetBlockedBots("allow_all")).toEqual([]);
  });
  it("drops unknown tokens and non-arrays", () => {
    expect(normalizeBlockedBots(["x", "CCBot", "CCBot"])).toEqual(["CCBot"]);
    expect(normalizeBlockedBots("GPTBot")).toEqual([]);
  });
});

describe("validateCustomRobots", () => {
  it("accepts directives, comments and blank lines", () => {
    expect(
      validateCustomRobots(
        "# hi\r\nUser-agent: X\n\nDisallow: /tmp/\nSitemap: https://a/b.xml  ",
      ),
    ).toEqual({
      ok: true,
      value: "# hi\nUser-agent: X\n\nDisallow: /tmp/\nSitemap: https://a/b.xml",
    });
    expect(validateCustomRobots("   ")).toEqual({ ok: true, value: "" });
  });
  it("names the offending line", () => {
    expect(validateCustomRobots("User-agent: X\nDisalow: /")).toEqual({
      ok: false,
      error: "invalid_line",
      line: 2,
    });
    expect(validateCustomRobots("User-agent: X\nDisallow:")).toMatchObject({
      error: "invalid_line",
    });
  });
  it("refuses rules that would join the group above", () => {
    expect(validateCustomRobots("Disallow: /x")).toEqual({
      ok: false,
      error: "needs_user_agent",
      line: 1,
    });
    // A Sitemap line needs no group.
    expect(validateCustomRobots("Sitemap: https://a/s.xml").ok).toBe(true);
  });
  it("caps the length", () => {
    expect(validateCustomRobots(`# ${"a".repeat(6000)}`)).toEqual({
      ok: false,
      error: "too_long",
    });
  });
});

describe("buildAgentsMd", () => {
  it("renders the llms.txt shape with per-locale sections", () => {
    const md = buildAgentsMd({
      siteName: "Demo [Shop]",
      description: "Bags and\nmore",
      origin: O,
      hasShop: true,
      sections: [
        {
          locale: "en",
          name: "English",
          hasBlog: true,
          hasShop: true,
          collections: [{ slug: "summer", title: "Summer", productCount: 4 }],
          pages: [
            { slug: "privacy", title: "Privacy policy", legal: true },
            { slug: "about", title: "About", legal: false },
          ],
        },
        {
          locale: "th",
          name: "ไทย",
          hasBlog: false,
          hasShop: true,
          collections: [],
          pages: [],
        },
      ],
    });
    expect(md.startsWith("# Demo Shop\n\n> Bags and more\n")).toBe(true);
    expect(md).toContain(`- [Sitemap](${O}/sitemap.xml)`);
    expect(md).toContain(
      `- [Product feed](${O}/feeds/google-merchant.xml?utm_source=ai_agent)`,
    );
    expect(md).toContain("## English (en)");
    expect(md).toContain(`- [Summer](${O}/en/collections/summer): 4 products`);
    expect(md).toContain(`### Policies\n\n- [Privacy policy](${O}/en/privacy)`);
    expect(md).toContain(`- [RSS feed](${O}/feed-en.xml?utm_source=ai_agent)`);
    expect(md).toContain("## ไทย (th)");
    expect(md).not.toContain("feed-th.xml");
  });

  it("omits shop links when there is no shop", () => {
    const md = buildAgentsMd({
      siteName: "Blog",
      description: "d",
      origin: O,
      hasShop: false,
      sections: [
        {
          locale: "en",
          name: "English",
          hasBlog: true,
          hasShop: false,
          collections: [],
          pages: [],
        },
      ],
    });
    expect(md).not.toContain("products");
    expect(md).not.toContain("google-merchant");
  });

  it("normalizes an override", () => {
    expect(normalizeAgentsOverride("  # Hi\r\n\r\ntext  ")).toBe(
      "# Hi\n\ntext",
    );
    expect(normalizeAgentsOverride("   ")).toBeNull();
    expect(normalizeAgentsOverride(42)).toBeNull();
  });
});

describe("feed utm tagging", () => {
  it("validates the source and tags links", () => {
    const src = feedUtmSource(
      new URL("https://a.example/feed-en.xml?utm_source=ChatGPT"),
    );
    expect(src).toBe("chatgpt");
    expect(tagFeedLink("https://a.example/en/blog/x?v=1", src, "rss")).toBe(
      "https://a.example/en/blog/x?v=1&utm_source=chatgpt&utm_medium=rss",
    );
    expect(tagFeedLink("https://a.example/en/blog/x", null, "rss")).toBe(
      "https://a.example/en/blog/x",
    );
  });
  it("turns tagging off for odd values", () => {
    for (const bad of ["<b>", "a b", "x".repeat(65), ""]) {
      const u = new URL("https://a.example/f.xml");
      u.searchParams.set("utm_source", bad);
      expect(feedUtmSource(u)).toBeNull();
    }
  });
});
