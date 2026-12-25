/**
 * GET /feeds/<channel>[-<locale>].<ext> — per-locale product feeds for
 * Google Merchant, Meta, TikTok and OpenAI. File names and query
 * parameters are documented in $lib/server/shop/feeds/index.ts.
 */
import { error } from "@sveltejs/kit";
import { parseFeedName, serveFeed } from "$lib/server/shop/feeds";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = ({ params, url, platform, locals }) => {
  const spec = parseFeedName(params.feed);
  if (!spec) throw error(404, "Unknown feed");
  return serveFeed(spec, { url, platform, locals });
};
