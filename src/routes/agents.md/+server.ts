import { resolveOrigin } from "$lib/seo";
import { resolveAgentsMd } from "$lib/server/seo/agents-data";
import type { RequestHandler } from "./$types";

/**
 * GET /agents.md — a Markdown map of the site for AI agents (store
 * summary, collections, policies, feeds and sitemap, per locale). The
 * same document is served at /llms.txt. Settings → Search & AI can
 * replace it with a hand-written text.
 */
export const GET: RequestHandler = async ({ url, locals, platform }) => {
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const body = await resolveAgentsMd({ locals, platform, origin });
  return new Response(body, {
    headers: {
      "Content-Type": "text/markdown; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
    },
  });
};
