import type { UserRole, AuthUser } from "./types";

/**
 * Role hierarchy: super_admin > admin > editor > author
 */
const ROLE_LEVEL: Record<UserRole, number> = {
  super_admin: 4,
  admin: 3,
  editor: 2,
  author: 1,
  // Storefront shoppers (v3.17 D1). Level 0 means hasRole(user, "author")
  // — the weakest admin gate — is already false for customers.
  customer: 0,
};

/** Check if user has at least the given role level */
export function hasRole(user: AuthUser | null, minRole: UserRole): boolean {
  if (!user) return false;
  return ROLE_LEVEL[user.role] >= ROLE_LEVEL[minRole];
}

/** Check if user can manage other users (admin+) */
export function canManageUsers(user: AuthUser | null): boolean {
  return hasRole(user, "admin");
}

/** Check if user can manage site settings (admin+) */
export function canManageSettings(user: AuthUser | null): boolean {
  return hasRole(user, "admin");
}

/**
 * Check if user can manage integration credentials (super_admin ONLY).
 *
 * Deliberately stricter than `canManageSettings`, which admits `admin`.
 * These values create charges and issue refunds against a live payment
 * account: a site title is reversible, a leaked Beam key is not. Where
 * the two differ, credentials belong with the narrower role.
 */
export function canManageSecrets(user: AuthUser | null): boolean {
  return hasRole(user, "super_admin");
}

/**
 * Check if user can see and run engine updates (super_admin ONLY).
 *
 * The updater dispatches GitHub Actions workflows in the site's own repo
 * that merge engine code and deploy it to production. That is a code
 * change to the running site, so it sits with the narrowest role, like
 * credentials.
 */
export function canManageUpdates(user: AuthUser | null): boolean {
  return hasRole(user, "super_admin");
}

/** Check if user can manage categories/tags (editor+) */
export function canManageTaxonomy(user: AuthUser | null): boolean {
  return hasRole(user, "editor");
}

/** Check if user can publish/unpublish any content (editor+) */
export function canPublish(user: AuthUser | null): boolean {
  return hasRole(user, "editor");
}

/** Check if user can edit a specific article */
export function canEditArticle(
  user: AuthUser | null,
  articleAuthorId: string,
): boolean {
  // Staff only: a customer never edits content, even if an id lined up.
  if (!user || !hasRole(user, "author")) return false;
  // Editor+ can edit any article, authors can only edit their own
  if (hasRole(user, "editor")) return true;
  return user.id === articleAuthorId;
}

/**
 * Narrows an article list to what the user can open. An author edits
 * only their own articles, and every other row would open a 403 page,
 * so their lists show their own articles only. Editors and up see all.
 */
export function articleListScope(user: AuthUser | null): {
  authorId?: string;
} {
  if (user && hasRole(user, "author") && !hasRole(user, "editor")) {
    return { authorId: user.id };
  }
  return {};
}

/** Check if user can delete any content (admin+) */
export function canDeleteAny(user: AuthUser | null): boolean {
  return hasRole(user, "admin");
}

/** Check if user can delete a specific article */
export function canDeleteArticle(
  user: AuthUser | null,
  articleAuthorId: string,
): boolean {
  if (!user || !hasRole(user, "author")) return false;
  if (hasRole(user, "admin")) return true;
  return user.id === articleAuthorId;
}

/**
 * Check whether the acting user is allowed to change the role / delete the
 * target user. Enforces three rules on top of the basic "admin can manage
 * users" check:
 *
 *   1. You can't change your own role or delete yourself — guard against
 *      a super_admin accidentally locking themselves out.
 *   2. Only a super_admin can promote someone to super_admin or demote a
 *      super_admin to a lower role.
 *   3. A regular admin can only manage author/editor accounts, not other
 *      admins (prevents lateral demotions).
 *   4. For a role change, pass `newRole`: the actor must also be allowed
 *      to GRANT it (`canAssignRole`). Without this a plain admin could
 *      promote an editor straight to admin or super_admin.
 *
 * The "at least one super_admin must remain" rule is enforced at the
 * action-handler level, where it can read the live row count.
 */
export function canManageUser(
  actor: AuthUser | null,
  target: { id: string; role: UserRole },
  newRole?: UserRole,
): boolean {
  if (!actor) return false;
  if (!canManageUsers(actor)) return false;
  if (actor.id === target.id) return false;
  if (target.role === "super_admin" && actor.role !== "super_admin") {
    return false;
  }
  if (actor.role === "admin" && target.role === "admin") return false;
  if (newRole !== undefined && !canAssignRole(actor, newRole)) return false;
  return true;
}

/**
 * May `actor` grant `role` to someone (role change or invitation)?
 *
 * A super_admin may grant any role. Every other user manager may grant
 * only roles strictly BELOW their own: an admin hands out editor and
 * author, never admin or super_admin.
 */
export function canAssignRole(actor: AuthUser | null, role: UserRole): boolean {
  if (!actor) return false;
  if (!canManageUsers(actor)) return false;
  if (!Object.hasOwn(ROLE_LEVEL, role)) return false;
  if (actor.role === "super_admin") return true;
  return ROLE_LEVEL[role] < ROLE_LEVEL[actor.role];
}

/**
 * May `actor` see (and revoke) a pending invitation?
 *
 * An invitation link is a bearer credential for an account at its role,
 * so it follows the same rule as granting that role directly: a plain
 * admin neither sees nor revokes an admin invitation a super_admin made.
 */
export function canManageInvitation(
  actor: AuthUser | null,
  invite: { role: UserRole },
): boolean {
  return canAssignRole(actor, invite.role);
}

/**
 * May `actor` see the raw token (the link itself) of an invitation?
 * Only its creator or a super_admin: other admins can see that it is
 * pending and revoke it, but cannot copy someone else's credential.
 */
export function canSeeInvitationToken(
  actor: AuthUser | null,
  invite: { role: UserRole; createdBy: string | null },
): boolean {
  if (!actor || !canManageInvitation(actor, invite)) return false;
  if (actor.role === "super_admin") return true;
  return invite.createdBy !== null && invite.createdBy === actor.id;
}
