/**
 * Saved views for admin index tables (IndexTable v2).
 *
 * A view is a name plus the list's query string, owned by one user.
 * Nothing here interprets the query: the index loader parses it exactly
 * as it parses the address bar, so a saved view can never reach further
 * than a hand-typed URL could.
 */
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";
import { nanoid } from "nanoid";
import { adminSavedViews } from "$lib/server/content/schema";
import { normaliseViewQuery } from "$lib/view-query";

export { normaliseViewQuery };

export type SavedView = { id: string; name: string; query: string };

/** Index names a view may belong to. Lowercase slug, short. */
export const RESOURCE_RE = /^[a-z][a-z0-9-]{0,31}$/;
export const MAX_NAME_LENGTH = 40;
export const MAX_QUERY_LENGTH = 500;
/** Per user and resource: tabs past this stop being scannable. */
export const MAX_VIEWS_PER_RESOURCE = 12;

export class SavedViewError extends Error {}

export async function listSavedViews(
  d1: D1Database,
  userId: string,
  resource: string,
): Promise<SavedView[]> {
  if (!RESOURCE_RE.test(resource)) return [];
  return drizzle(d1)
    .select({
      id: adminSavedViews.id,
      name: adminSavedViews.name,
      query: adminSavedViews.query,
    })
    .from(adminSavedViews)
    .where(
      and(
        eq(adminSavedViews.userId, userId),
        eq(adminSavedViews.resource, resource),
      ),
    )
    .orderBy(asc(adminSavedViews.createdAt), asc(adminSavedViews.id))
    .all();
}

export async function createSavedView(
  d1: D1Database,
  input: { userId: string; resource: string; name: string; query: string },
  now: Date = new Date(),
): Promise<SavedView> {
  const resource = input.resource.trim();
  const name = input.name.trim().replace(/\s+/g, " ");
  const query = normaliseViewQuery(input.query);
  if (!RESOURCE_RE.test(resource)) throw new SavedViewError("Invalid resource");
  if (!name) throw new SavedViewError("Name is required");
  if (name.length > MAX_NAME_LENGTH)
    throw new SavedViewError("Name is too long");
  if (!query) throw new SavedViewError("Nothing to save: no filter is applied");
  if (query.length > MAX_QUERY_LENGTH)
    throw new SavedViewError("Query is too long");

  const db = drizzle(d1);
  const [{ n }] = await db
    .select({ n: sql<number>`count(*)` })
    .from(adminSavedViews)
    .where(
      and(
        eq(adminSavedViews.userId, input.userId),
        eq(adminSavedViews.resource, resource),
      ),
    )
    .all();
  if (n >= MAX_VIEWS_PER_RESOURCE) {
    throw new SavedViewError("Too many saved views; delete one first");
  }
  const row = {
    id: nanoid(),
    userId: input.userId,
    resource,
    name,
    query,
    createdAt: now.toISOString(),
  };
  await db.insert(adminSavedViews).values(row);
  return { id: row.id, name: row.name, query: row.query };
}

/** Deletes only the caller's own view; returns whether one was removed. */
export async function deleteSavedView(
  d1: D1Database,
  userId: string,
  id: string,
): Promise<boolean> {
  const res = await d1
    .prepare("DELETE FROM admin_saved_views WHERE id = ?1 AND user_id = ?2")
    .bind(id, userId)
    .run();
  return ((res.meta as { changes?: number })?.changes ?? 0) > 0;
}
