/**
 * The guards in ./guards only help if hooks.server.ts and the routes use
 * them. hooks.server.ts imports `$app/*` and Worker bindings, so its
 * wiring is pinned structurally here; the guard logic itself is covered
 * by guards.test.ts.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url).pathname, "utf8");

const hooks = read("../../../hooks.server.ts");
const order = (
  /export const handle = sequence\(([\s\S]*?)\);/.exec(hooks)?.[1] ?? ""
)
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);

describe("hooks.server.ts", () => {
  it("redirects plain http before anything else runs", () => {
    expect(order[0]).toBe("httpsRedirectHook");
    expect(hooks).toMatch(/httpsRedirectTarget\(event\.url, dev\)/);
    expect(hooks).toMatch(/status: 301/);
  });

  it("guards admin writes after auth, inside the cache/header hooks", () => {
    const at = (n: string) => order.indexOf(n);
    expect(at("adminWriteGuardHook")).toBeGreaterThan(at("authHook"));
    expect(at("adminWriteGuardHook")).toBeGreaterThan(at("cacheHook"));
    expect(at("adminWriteGuardHook")).toBeGreaterThan(
      at("securityHeadersHook"),
    );
    expect(hooks).toMatch(/isBlockedAdminWrite\(\s*event\.request\.method/);
  });

  it("sends HSTS on https and no longer claims Cloudflare does", () => {
    expect(hooks).toMatch(/event\.url\.protocol === "https:"/);
    expect(hooks).toContain('"Strict-Transport-Security", HSTS_VALUE');
    expect(hooks).not.toMatch(/HSTS is set by Cloudflare/);
  });
});

describe("admin routes use a real staff check, not just locals.user", () => {
  for (const route of [
    "articles/new/+page.server.ts",
    "articles/+page.server.ts",
    "articles/[id]/+page.server.ts",
    "articles/[id]/history/+page.server.ts",
    "articles/[id]/history/[versionId]/+page.server.ts",
    "hello/+page.server.ts",
  ]) {
    it(route, () => {
      const src = read(`../../../routes/(admin)/admin/${route}`);
      expect(src).toContain('from "$lib/server/auth/require"');
      expect(src).toMatch(/requireAuthor\(locals\)/);
      // The old local helper only checked for a session.
      expect(src).not.toMatch(/function requireAuthor/);
    });
  }

  it("GET /api/media requires author", () => {
    const src = read("../../../routes/api/media/+server.ts");
    const get = src.slice(src.indexOf("export const GET"));
    expect(get).toMatch(/hasRole\(locals\.user, "author"\)/);
  });
});

describe("first-admin bootstrap", () => {
  it("promotes through the conditional claim, never unconditionally", () => {
    const src = read("../../../routes/(admin)/admin/signup/+page.server.ts");
    expect(src).toContain("claimFirstSuperAdmin(");
    expect(src).toContain("discardBootstrapUser(");
    expect(src).not.toContain("promoteToSuperAdmin");
  });
});

describe("invitation accept", () => {
  it("consumes the invitation before granting its role", () => {
    const src = read(
      "../../../routes/(admin)/admin/invite/[token]/+page.server.ts",
    );
    const action = src.slice(src.indexOf("export const actions"));
    expect(action.indexOf("consumeInvitation(")).toBeGreaterThan(-1);
    expect(action.indexOf("consumeInvitation(")).toBeLessThan(
      action.indexOf("set({ role: invite.role"),
    );
  });
});

describe("users page", () => {
  const src = read("../../../routes/(admin)/admin/users/+page.server.ts");

  it("checks the requested role on role changes and invites", () => {
    expect(src).toMatch(/canManageUser\(locals\.user, target, role\)/);
    expect(src).toMatch(/!canAssignRole\(locals\.user, role\)/);
  });

  it("filters invitations and masks tokens per actor", () => {
    expect(src).toMatch(/canManageInvitation\(actor/);
    expect(src).toMatch(/canSeeInvitationToken\(actor, i\) \? i\.token : null/);
  });

  it("checks permission before revoking an invitation", () => {
    const revoke = src.slice(src.indexOf("revokeInvite:"));
    expect(revoke.indexOf("canManageInvitation(")).toBeGreaterThan(-1);
    expect(revoke.indexOf("canManageInvitation(")).toBeLessThan(
      revoke.indexOf("revokeInvitation("),
    );
  });
});
