import { describe, expect, it } from "vitest";
import {
  ADMIN_SCOPES,
  ALL_SCOPES,
  CONTENT_SCOPES,
  isAdminScope,
  isKnownScope,
  scopeAllows,
} from "./api-scopes";

describe("api scopes", () => {
  it("content and admin scopes are disjoint and both listed", () => {
    for (const s of ADMIN_SCOPES)
      expect((CONTENT_SCOPES as readonly string[]).includes(s)).toBe(false);
    expect(ALL_SCOPES).toHaveLength(
      CONTENT_SCOPES.length + ADMIN_SCOPES.length,
    );
    expect(isAdminScope("orders:read")).toBe(true);
    expect(isAdminScope("articles:read")).toBe(false);
    expect(isKnownScope("inventory:write")).toBe(true);
    expect(isKnownScope("orders:delete")).toBe(false);
  });

  it("*:read covers content reads only", () => {
    expect(scopeAllows(["*:read"], "articles:read")).toBe(true);
    for (const s of ADMIN_SCOPES)
      expect(scopeAllows(["*:read"], s)).toBe(false);
  });

  it("each admin scope grants exactly itself (no write ⇒ read implication)", () => {
    expect(scopeAllows(["inventory:write"], "inventory:write")).toBe(true);
    expect(scopeAllows(["inventory:write"], "inventory:read")).toBe(false);
    expect(scopeAllows(["orders:read"], "customers:read")).toBe(false);
    expect(scopeAllows([], "orders:read")).toBe(false);
  });
});
