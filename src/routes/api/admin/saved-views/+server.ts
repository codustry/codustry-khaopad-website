/**
 * /api/admin/saved-views — per-user saved views for admin index tables.
 *
 *   POST   { resource, name, query } → 201 { view }
 *   DELETE ?id=<id>                   → 204
 *
 * Signed-in editor+ only (the lowest role that sees an index table).
 * A view is private to its owner: the user id comes from the session,
 * never from the body, and DELETE matches on (id, user_id).
 */
import { error, json } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import {
  SavedViewError,
  createSavedView,
  deleteSavedView,
} from "$lib/server/admin/saved-views";
import type { RequestHandler } from "./$types";

function guard(locals: App.Locals, platform: App.Platform | undefined) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!hasRole(locals.user, "editor")) throw error(403, "Forbidden");
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  return { user: locals.user, db: env.DB };
}

export const POST: RequestHandler = async ({ request, locals, platform }) => {
  const { user, db } = guard(locals, platform);
  const body = (await request.json().catch(() => null)) as {
    resource?: unknown;
    name?: unknown;
    query?: unknown;
  } | null;
  if (!body) throw error(400, "Invalid JSON");
  try {
    const view = await createSavedView(db, {
      userId: user.id,
      resource: String(body.resource ?? ""),
      name: String(body.name ?? ""),
      query: String(body.query ?? ""),
    });
    return json({ view }, { status: 201 });
  } catch (err) {
    if (err instanceof SavedViewError) throw error(400, err.message);
    throw err;
  }
};

export const DELETE: RequestHandler = async ({ url, locals, platform }) => {
  const { user, db } = guard(locals, platform);
  const id = url.searchParams.get("id")?.trim();
  if (!id) throw error(400, "Missing id");
  const removed = await deleteSavedView(db, user.id, id);
  if (!removed) throw error(404, "Not found");
  return new Response(null, { status: 204 });
};
