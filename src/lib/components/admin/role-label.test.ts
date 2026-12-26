import { describe, expect, it, vi } from "vitest";

vi.mock("$lib/paraglide/messages", () => ({
  cms_role_super_admin: () => "ผู้ดูแลสูงสุด",
  cms_role_admin: () => "ผู้ดูแล",
  cms_role_editor: () => "บรรณาธิการ",
  cms_role_author: () => "ผู้เขียน",
}));

const { roleLabel } = await import("./role-label");

describe("roleLabel", () => {
  it("names a role in the admin language", () => {
    expect(roleLabel("editor")).toBe("บรรณาธิการ");
    expect(roleLabel("author")).toBe("ผู้เขียน");
  });
  it("falls back to the stored value for an unknown role", () => {
    expect(roleLabel("robot")).toBe("robot");
  });
});
