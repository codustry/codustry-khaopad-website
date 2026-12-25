import { resolveOrigin } from "$lib/seo";
import { resolveAgentsMd } from "$lib/server/seo/agents-data";
import type { RequestHandler } from "./$types";

/**
 * GET /llms.txt — mirrors /agents.md (llms.txt proposal: H1 title, a `>`
 * summary, then Markdown link lists). Served as text/plain, which is
 * what most llms.txt readers expect.
 */
export const GET: RequestHandler = async ({ url, locals, platform }) => {
  const origin = resolveOrigin(url, platform?.env?.PUBLIC_SITE_URL);
  const body = await resolveAgentsMd({ locals, platform, origin });
  return new Response(body, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=300, s-maxage=3600",
    },
  });
};
