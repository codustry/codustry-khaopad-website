/**
 * Bootstrap helpers — decide whether the public `/signup` route is still open.
 *
 * Sign-up is a one-shot: the very first caller becomes `super_admin` and the
 * route locks forever. After that, admins invite users from /admin/users.
 */
import { drizzle } from "drizzle-orm/d1";
import { eq, sql } from "drizzle-orm";
import * as schema from "../content/schema";

export async function hasAnySuperAdmin(d1: D1Database): Promise<boolean> {
  const db = drizzle(d1, { schema });
  const row = await db
    .select({ count: sql<number>`count(*)` })
    .from(schema.users)
    .where(eq(schema.users.role, "super_admin"))
    .get();
  return (row?.count ?? 0) > 0;
}

/**
 * Promote `userId` to super_admin ONLY if no super_admin exists yet.
 *
 * The check and the write are one SQL statement, so they cannot
 * interleave: when several first-admin sign-ups race (the
 * `hasAnySuperAdmin` pre-check runs before Better Auth's slow password
 * hash, so the window is wide), exactly one UPDATE matches and every
 * other one changes zero rows. Returns whether this call won.
 */
export async function claimFirstSuperAdmin(
  d1: D1Database,
  userId: string,
): Promise<boolean> {
  const now = new Date().toISOString();
  const result = await d1
    .prepare(
      `UPDATE users SET role = 'super_admin', updated_at = ?
       WHERE id = ?
         AND NOT EXISTS (SELECT 1 FROM users WHERE role = 'super_admin')`,
    )
    .bind(now, userId)
    .run();
  return (result.meta?.changes ?? 0) > 0;
}

/**
 * Remove an account created by a bootstrap attempt that lost the race.
 * Sessions and credential accounts cascade on the FK.
 */
export async function discardBootstrapUser(
  d1: D1Database,
  userId: string,
): Promise<void> {
  const db = drizzle(d1, { schema });
  await db.delete(schema.users).where(eq(schema.users.id, userId));
}
