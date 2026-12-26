import { error } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { mediaSecurityHeaders } from "$lib/server/media/content-type";
import type { RequestHandler } from "./$types";

/**
 * GET /api/media/[id]
 *
 * Streams the R2 object for the given media id. Public on www (so `<img>` tags
 * in article bodies just work), public on cms (so the library previews work).
 */
export const GET: RequestHandler = async ({ locals, params, setHeaders }) => {
  const record = await locals.media.get(params.id);
  if (!record) throw error(404, "Not found");

  // Optional CDN (MEDIA_PUBLIC_BASE_URL): hand off to the bucket's custom
  // domain using the key STORED on the row. Old /api/media/<id> links keep
  // working either way. 302 (not 301) so toggling the config isn't cached
  // forever by browsers.
  const cdnUrl = locals.media.getCdnUrl(record.r2Key);
  if (cdnUrl) {
    return new Response(null, {
      status: 302,
      headers: {
        Location: cdnUrl,
        "Cache-Control": "public, max-age=3600",
      },
    });
  }

  const stream = await locals.media.getFile(record.r2Key);
  if (!stream) throw error(404, "Not found");

  setHeaders({
    "Content-Type": record.mimeType,
    "Content-Length": String(record.size),
    "Cache-Control": "public, max-age=31536000, immutable",
    // Sandboxing CSP + nosniff on every file; non-inline types download.
    ...mediaSecurityHeaders(record.mimeType, record.filename),
  });

  return new Response(stream);
};

/**
 * DELETE /api/media/[id]
 *
 * Admin+ only. Removes both the R2 object and the metadata row.
 */
export const DELETE: RequestHandler = async ({ locals, params }) => {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!hasRole(locals.user, "admin")) throw error(403, "Forbidden");
  // No surface gate: `/api/*` classifies as `www` under path-prefix routing
  // (see POST /api/media). The role check above is the real gate.

  const record = await locals.media.get(params.id);
  if (!record) throw error(404, "Not found");

  await locals.media.delete(params.id);
  return new Response(null, { status: 204 });
};
