import { describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  siteName: null as string | null,
  appName: "Khao Pad CMS",
}));

vi.mock("$app/state", () => ({
  page: {
    get data() {
      return { siteName: state.siteName };
    },
  },
}));
vi.mock("$lib/paraglide/messages", () => ({
  cms_app_name: () => state.appName,
}));

const { adminBrand, adminTitle } = await import("./admin-title");

describe("admin brand", () => {
  it("prefers the site name", () => {
    state.siteName = "ร้านของฉัน";
    expect(adminBrand()).toBe("ร้านของฉัน");
    expect(adminTitle("คำสั่งซื้อ")).toBe("คำสั่งซื้อ — ร้านของฉัน");
  });

  it("falls back to the deployment's app name, then Khao Pad", () => {
    state.siteName = "  ";
    state.appName = "Deployment Admin";
    expect(adminBrand()).toBe("Deployment Admin");
    state.appName = "";
    expect(adminBrand()).toBe("Khao Pad");
    state.appName = "Khao Pad CMS";
  });

  it("an explicit argument wins and empty parts are dropped", () => {
    state.siteName = null;
    expect(adminBrand("Shop A")).toBe("Shop A");
    expect(adminTitle("", null, "Orders", undefined)).toBe(
      "Orders — Khao Pad CMS",
    );
  });
});
