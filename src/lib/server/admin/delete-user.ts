import { dbErrorMessage } from "$lib/db-error";
/**
 * Remove a staff/customer account without tripping foreign keys.
 *
 * - Articles and pages have a NOT NULL author with no ON DELETE action:
 *   they block the delete, and the message names what blocks it (the old
 *   handler reported "still authors articles" for ANY constraint error).
 * - media.uploaded_by also has no ON DELETE action, but an upload is not
 *   ownership — the file stays and the uploader link is cleared in the
 *   same batch as the delete.
 */
import { count, eq } from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import * as schema from "$lib/server/content/schema";

type Db = DrizzleD1Database<typeof schema>;

export type DeleteUserResult =
  { ok: true } | { ok: false; status: 400 | 500; error: string };

export async function findDeleteBlockers(
  db: Db,
  userId: string,
): Promise<string | null> {
  const [articles, pages] = await Promise.all([
    db
      .select({ n: count() })
      .from(schema.articles)
      .where(eq(schema.articles.authorId, userId))
      .get(),
    db
      .select({ n: count() })
      .from(schema.pages)
      .where(eq(schema.pages.authorId, userId))
      .get(),
  ]);
  const parts: string[] = [];
  if (articles?.n) {
    parts.push(`${articles.n} article${articles.n === 1 ? "" : "s"}`);
  }
  if (pages?.n) parts.push(`${pages.n} page${pages.n === 1 ? "" : "s"}`);
  if (parts.length === 0) return null;
  return `This user still authors ${parts.join(" and ")}. Reassign or delete them before removing the account.`;
}

export async function deleteUserAccount(
  db: Db,
  userId: string,
): Promise<DeleteUserResult> {
  const blockers = await findDeleteBlockers(db, userId);
  if (blockers) return { ok: false, status: 400, error: blockers };
  try {
    await db.batch([
      db
        .update(schema.media)
        .set({ uploadedBy: null })
        .where(eq(schema.media.uploadedBy, userId)),
      db.delete(schema.users).where(eq(schema.users.id, userId)),
    ]);
    return { ok: true };
  } catch (err) {
    const msg = dbErrorMessage(err);
    if (/FOREIGN KEY|constraint/i.test(msg)) {
      return {
        ok: false,
        status: 400,
        error:
          "This user is still referenced by other content and can't be removed yet.",
      };
    }
    return { ok: false, status: 500, error: msg };
  }
}
