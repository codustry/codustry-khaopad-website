import { describe, it, expect } from "vitest";
import {
  articleListScope,
  canAssignRole,
  canDeleteArticle,
  canEditArticle,
  canManageInvitation,
  canManageSecrets,
  canManageUpdates,
  canManageSettings,
  canManageUser,
  canSeeInvitationToken,
} from "./permissions";
import type { AuthUser } from "./types";

const user = (role: AuthUser["role"]) => ({ id: "u1", role }) as AuthUser;

describe("canManageSecrets", () => {
  it("allows only super_admin", () => {
    expect(canManageSecrets(user("super_admin"))).toBe(true);
    expect(canManageSecrets(user("admin"))).toBe(false);
    expect(canManageSecrets(user("editor"))).toBe(false);
    expect(canManageSecrets(user("author"))).toBe(false);
  });

  it("denies an unauthenticated user", () => {
    expect(canManageSecrets(null)).toBe(false);
  });

  it("is strictly narrower than canManageSettings", () => {
    // The whole point of a separate helper. If these ever converge, an
    // `admin` silently gains the ability to read/replace live payment
    // credentials — so assert the divergence, not just each value.
    expect(canManageSettings(user("admin"))).toBe(true);
    expect(canManageSecrets(user("admin"))).toBe(false);
  });
});

const actor = (id: string, role: AuthUser["role"]) =>
  ({ id, role }) as AuthUser;

describe("canAssignRole", () => {
  it("lets a super_admin grant any role", () => {
    const sa = actor("sa", "super_admin");
    for (const r of ["super_admin", "admin", "editor", "author"] as const) {
      expect(canAssignRole(sa, r), r).toBe(true);
    }
  });

  it("lets a plain admin grant only roles below admin", () => {
    const a = actor("a", "admin");
    expect(canAssignRole(a, "editor")).toBe(true);
    expect(canAssignRole(a, "author")).toBe(true);
    expect(canAssignRole(a, "admin")).toBe(false);
    expect(canAssignRole(a, "super_admin")).toBe(false);
  });

  it("denies non-managers, anonymous users and unknown roles", () => {
    expect(canAssignRole(actor("e", "editor"), "author")).toBe(false);
    expect(canAssignRole(null, "author")).toBe(false);
    expect(canAssignRole(actor("sa", "super_admin"), "toString" as never)).toBe(
      false,
    );
  });
});

describe("canManageUser with a new role", () => {
  const editor = { id: "e1", role: "editor" as const };

  it("refuses a plain admin promoting an editor to super_admin or admin", () => {
    const a = actor("a", "admin");
    expect(canManageUser(a, editor, "super_admin")).toBe(false);
    expect(canManageUser(a, editor, "admin")).toBe(false);
  });

  it("still lets a plain admin move editors and authors between themselves", () => {
    const a = actor("a", "admin");
    expect(canManageUser(a, editor, "author")).toBe(true);
    expect(canManageUser(a, editor)).toBe(true);
  });

  it("lets a super_admin promote", () => {
    expect(canManageUser(actor("sa", "super_admin"), editor, "admin")).toBe(
      true,
    );
  });
});

describe("invitation visibility", () => {
  const sa = actor("sa", "super_admin");
  const a = actor("a", "admin");
  const a2 = actor("a2", "admin");

  it("hides admin invitations from plain admins", () => {
    expect(canManageInvitation(a, { role: "admin" })).toBe(false);
    expect(canManageInvitation(sa, { role: "admin" })).toBe(true);
    expect(canManageInvitation(a, { role: "editor" })).toBe(true);
  });

  it("shows the raw token only to its creator or a super_admin", () => {
    const invite = { role: "editor" as const, createdBy: "a" };
    expect(canSeeInvitationToken(a, invite)).toBe(true);
    expect(canSeeInvitationToken(a2, invite)).toBe(false);
    expect(canSeeInvitationToken(sa, invite)).toBe(true);
    expect(canSeeInvitationToken(a, { role: "editor", createdBy: null })).toBe(
      false,
    );
    expect(canSeeInvitationToken(a, { role: "admin", createdBy: "a" })).toBe(
      false,
    );
  });
});

describe("article permissions are staff-only", () => {
  it("never lets a customer edit or delete, even their own id", () => {
    const c = actor("c1", "customer");
    expect(canEditArticle(c, "c1")).toBe(false);
    expect(canDeleteArticle(c, "c1")).toBe(false);
  });

  it("keeps author ownership rules", () => {
    const au = actor("au", "author");
    expect(canEditArticle(au, "au")).toBe(true);
    expect(canEditArticle(au, "other")).toBe(false);
    expect(canDeleteArticle(au, "au")).toBe(true);
  });
});

describe("canManageUpdates", () => {
  it("allows only super_admin", () => {
    expect(canManageUpdates(user("super_admin"))).toBe(true);
    for (const role of ["admin", "editor", "author", "customer"] as const) {
      expect(canManageUpdates(user(role))).toBe(false);
    }
  });

  it("denies an unauthenticated user", () => {
    expect(canManageUpdates(null)).toBe(false);
  });
});

describe("articleListScope", () => {
  it("limits an author to their own articles", () => {
    expect(articleListScope(user("author"))).toEqual({ authorId: "u1" });
  });

  it("leaves editors and up unscoped", () => {
    for (const role of ["editor", "admin", "super_admin"] as const) {
      expect(articleListScope(user(role))).toEqual({});
    }
  });

  it("agrees with canEditArticle: every scoped row is editable", () => {
    const author = user("author");
    const { authorId } = articleListScope(author);
    expect(canEditArticle(author, authorId!)).toBe(true);
  });
});
