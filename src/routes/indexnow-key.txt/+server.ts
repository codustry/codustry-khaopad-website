import { error } from "@sveltejs/kit";
import { isValidIndexNowKey } from "$lib/server/seo/indexnow";
import type { RequestHandler } from "./$types";

/**
 * GET /indexnow-key.txt — the IndexNow key file. Engines fetch it (the
 * `keyLocation` of every submission) to confirm the site owns the key.
 * 404 when IndexNow is not configured.
 */
export const GET: RequestHandler = ({ platform }) => {
  const key = platform?.env?.INDEXNOW_KEY;
  if (!isValidIndexNowKey(key)) throw error(404, "Not found");
  return new Response(key, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=3600",
    },
  });
};
