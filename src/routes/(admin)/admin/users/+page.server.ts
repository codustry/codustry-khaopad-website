import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { count, desc, eq } from "drizzle-orm";
import * as schema from "$lib/server/content/schema";
import {
  canAssignRole,
  canManageInvitation,
  canManageUser,
  canManageUsers,
  canSeeInvitationToken,
} from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { deleteUserAccount } from "$lib/server/admin/delete-user";
import {
  createInvitation,
  findInvitationById,
  listInvitations,
  listPendingInvitationsForEmail,
  revokeInvitation,
  type InvitationRole,
} from "$lib/server/invitations";
import type { UserRole } from "$lib/server/auth/types";
import type { Actions, PageServerLoad } from "./$types";

const VALID_INVITE_ROLES: ReadonlyArray<InvitationRole> = [
  "admin",
  "editor",
  "author",
];

const VALID_ROLES = [
  "super_admin",
  "admin",
  "editor",
  "author",
] as const satisfies readonly UserRole[];

function isValidRole(value: unknown): value is UserRole {
  return (
    typeof value === "string" &&
    (VALID_ROLES as readonly string[]).includes(value)
  );
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageUsers(locals.user)) {
    throw error(403, "Only admins and super admins can manage users.");
  }
  if (!platform?.env?.DB) throw error(503, "Platform not configured");

  const db = drizzle(platform.env.DB, { schema });
  const [items, invites] = await Promise.all([
    db
      .select({
        id: schema.users.id,
        name: schema.users.name,
        email: schema.users.email,
        role: schema.users.role,
        createdAt: schema.users.createdAt,
        image: schema.users.image,
      })
      .from(schema.users)
      .orderBy(desc(schema.users.createdAt)),
    listInvitations(platform.env.DB),
  ]);

  // Surface only outstanding invites — accepted ones are noise.
  //
  // The token IS the credential. A plain admin does not see invitations
  // for a role they could not grant themselves (an admin invite made by
  // a super_admin), and gets the raw token only for invitations they
  // created; a super_admin sees every token.
  const now = Date.now();
  const actor = locals.user;
  const outstandingInvites = invites
    .filter((i) => !i.acceptedAt && new Date(i.expiresAt).getTime() > now)
    .filter((i) => canManageInvitation(actor, { role: i.role }))
    .map((i) => ({
      id: i.id,
      email: i.email,
      role: i.role,
      token: canSeeInvitationToken(actor, i) ? i.token : null,
      expiresAt: i.expiresAt,
      createdAt: i.createdAt,
    }));

  return {
    items,
    invites: outstandingInvites,
    me: {
      id: locals.user.id,
      role: locals.user.role,
    },
  };
};

/** Run the action body inside a "must be an admin+" gate. */
function requireUserManager(locals: App.Locals) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!canManageUsers(locals.user)) {
    throw error(403, "Only admins and super admins can manage users.");
  }
}

/** Read a user row by id. Returns null when not found. */
async function findUser(d1: D1Database, id: string) {
  const db = drizzle(d1, { schema });
  const row = await db
    .select({ id: schema.users.id, role: schema.users.role })
    .from(schema.users)
    .where(eq(schema.users.id, id))
    .get();
  return row ?? null;
}

/** Count remaining super_admins. Used to block the last-super-admin demotion. */
async function countSuperAdmins(d1: D1Database): Promise<number> {
  const db = drizzle(d1, { schema });
  const row = await db
    .select({ n: count() })
    .from(schema.users)
    .where(eq(schema.users.role, "super_admin"))
    .get();
  return row?.n ?? 0;
}

export const actions: Actions = {
  /**
   * Change a user's role. Enforces every guard in the spec:
   *   - Acting user is an admin+
   *   - Cannot change own role
   *   - Cannot demote the last super_admin
   *   - Plain admins cannot touch other admins or super_admins
   */
  updateRole: async ({ request, locals, platform }) => {
    requireUserManager(locals);
    if (!platform?.env?.DB) throw error(503, "Platform not configured");

    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    const role = String(form.get("role") ?? "").trim();

    if (!id) return fail(400, { error: "Missing user id." });
    if (!isValidRole(role)) {
      return fail(400, { error: `Invalid role: ${role}` });
    }

    const target = await findUser(platform.env.DB, id);
    if (!target) return fail(404, { error: "User not found." });

    if (!canManageUser(locals.user, target, role)) {
      return fail(403, {
        error:
          locals.user!.id === target.id
            ? "You can't change your own role."
            : !canAssignRole(locals.user, role)
              ? "You can't grant a role at or above your own."
              : "You can't change this user's role.",
      });
    }

    // Last-super-admin guard: only relevant when *demoting* a super_admin.
    if (target.role === "super_admin" && role !== "super_admin") {
      const remaining = await countSuperAdmins(platform.env.DB);
      if (remaining <= 1) {
        return fail(400, {
          error: "At least one super admin must remain.",
        });
      }
    }

    const db = drizzle(platform.env.DB, { schema });
    const now = new Date().toISOString();
    await db
      .update(schema.users)
      .set({ role, updatedAt: now })
      .where(eq(schema.users.id, id));

    await logAudit(platform.env.DB, locals.user!.id, "user.role_change", id, {
      from: target.role,
      to: role,
    });
    return { ok: true };
  },

  /**
   * Hard-delete a user. Sessions and accounts cascade automatically (FK
   * `onDelete: cascade`). Articles authored by this user are kept; the
   * `authorId` foreign key uses `onDelete: NO ACTION` so the database
   * blocks the delete unless authorship is reassigned. We surface that as
   * a 400 instead of a 500.
   */
  delete: async ({ request, locals, platform }) => {
    requireUserManager(locals);
    if (!platform?.env?.DB) throw error(503, "Platform not configured");

    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing user id." });

    const target = await findUser(platform.env.DB, id);
    if (!target) return fail(404, { error: "User not found." });

    if (!canManageUser(locals.user, target)) {
      return fail(403, {
        error:
          locals.user!.id === target.id
            ? "You can't remove your own account."
            : "You can't remove this user.",
      });
    }

    if (target.role === "super_admin") {
      const remaining = await countSuperAdmins(platform.env.DB);
      if (remaining <= 1) {
        return fail(400, {
          error: "At least one super admin must remain.",
        });
      }
    }

    const removed = await deleteUserAccount(
      drizzle(platform.env.DB, { schema }),
      id,
    );
    if (!removed.ok) {
      return fail(removed.status, { error: removed.error });
    }

    await logAudit(platform.env.DB, locals.user!.id, "user.delete", id, {
      role: target.role,
    });
    return { ok: true };
  },

  /**
   * Generate a one-shot signup link. Returns the token to the client so
   * the UI can build the full URL with the request origin (we don't
   * have access to it here without sniffing headers).
   */
  invite: async ({ request, locals, platform }) => {
    requireUserManager(locals);
    if (!platform?.env?.DB) throw error(503, "Platform not configured");

    const form = await request.formData();
    const email = String(form.get("email") ?? "").trim();
    const role = String(form.get("role") ?? "").trim() as InvitationRole;

    if (!email || !email.includes("@")) {
      return fail(400, { error: "A valid email is required." });
    }
    if (!VALID_INVITE_ROLES.includes(role)) {
      return fail(400, { error: `Invalid role: ${role}` });
    }
    // Same rule as a direct role change: only grant roles below your own
    // (a super_admin may grant any).
    if (!canAssignRole(locals.user, role)) {
      return fail(403, {
        error: "Admins can only invite editors and authors.",
      });
    }

    // One live link per address: creating this invitation replaces any
    // earlier unredeemed one. Only allowed when the actor could revoke
    // each of those directly — a plain admin can't silently cancel an
    // admin invitation a super_admin issued.
    const pending = await listPendingInvitationsForEmail(
      platform.env.DB,
      email,
    );
    if (pending.some((p) => !canManageInvitation(locals.user, p))) {
      return fail(409, {
        error:
          "This address already has a pending invitation you can't replace. Ask a super admin.",
      });
    }

    const created = await createInvitation(platform.env.DB, {
      email,
      role,
      createdBy: locals.user!.id,
    });

    for (const p of pending) {
      await logAudit(
        platform.env.DB,
        locals.user!.id,
        "invitation.revoke",
        p.id,
        { replacedBy: created.id },
      );
    }
    await logAudit(
      platform.env.DB,
      locals.user!.id,
      "invitation.create",
      created.id,
      { email, role },
    );

    return {
      ok: true,
      invite: {
        token: created.token,
        email,
        role,
        expiresAt: created.expiresAt,
      },
    };
  },

  revokeInvite: async ({ request, locals, platform }) => {
    requireUserManager(locals);
    if (!platform?.env?.DB) throw error(503, "Platform not configured");

    const form = await request.formData();
    const id = String(form.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing invitation id." });

    // Same visibility rule as the list: a plain admin can't revoke (or
    // probe for) an admin invitation a super_admin issued.
    const invite = await findInvitationById(platform.env.DB, id);
    if (!invite || !canManageInvitation(locals.user, invite)) {
      return fail(404, { error: "Invitation not found." });
    }

    await revokeInvitation(platform.env.DB, id);
    await logAudit(
      platform.env.DB,
      locals.user!.id,
      "invitation.revoke",
      id,
      {},
    );
    return { ok: true };
  },
};
