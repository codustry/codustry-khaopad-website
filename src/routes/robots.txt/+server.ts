import { resolveOrigin } from "$lib/seo";
import {
  ROBOTS_BLOCKED_BOTS_KEY,
  ROBOTS_CUSTOM_KEY,
  buildRobotsTxt,
  normalizeBlockedBots,
} from "$lib/server/seo/robots";
import type { RequestHandler } from "./$types";

/**
 * GET /robots.txt
 *
 * Per-environment. Production allows all; staging emits Disallow: /
 * to keep the preview off Google. Driven by `WORKERS_ENV` (a wrangler
 * `[vars]` binding); unset counts as non-production (fail-closed).
 *
 * Always emits a `Sitemap:` line pointing at the sitemap index, so
 * crawlers find the per-locale sitemaps automatically. In production the
 * AI-crawler blocks and custom lines from Settings → Search & AI are
 * added (see $lib/server/seo/robots.ts).
 */
export const GET: RequestHandler = async ({ url, platform, locals }) => {
  // Fail-closed (#145): unset means "someone deployed a second worker and
  // forgot the var" far more often than it means production — and the
  // failure modes are asymmetric. A production site accidentally serving
  // Disallow is noticed and fixed in a day; a preview worker accidentally
  // serving Allow competes with production as duplicate content until
  // someone happens to search for it. wrangler.toml now sets the var in
  // every env template, so shipped configs are unaffected.
  const env =
    (platform?.env as { WORKERS_ENV?: string } | undefined)?.WORKERS_ENV ??
    "unset";
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);

  // AI-crawler rules and custom lines from Settings → Search & AI. Only
  // read in production: buildRobotsTxt ignores them everywhere else.
  let blockedBots: string[] = [];
  let custom: string | null = null;
  if (env === "production") {
    try {
      const settings = await locals.content.getSettings();
      blockedBots = normalizeBlockedBots(settings[ROBOTS_BLOCKED_BOTS_KEY]);
      const raw = settings[ROBOTS_CUSTOM_KEY];
      custom = typeof raw === "string" ? raw : null;
    } catch {
      // Settings unavailable: serve the generated base.
    }
  }

  return new Response(
    buildRobotsTxt({ workersEnv: env, origin, blockedBots, custom }),
    {
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "public, max-age=300, s-maxage=3600",
      },
    },
  );
};
