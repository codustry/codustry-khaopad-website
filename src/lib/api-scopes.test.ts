import { describe, expect, it } from "vitest";
import {
  ADMIN_SCOPES,
  ALL_SCOPES,
  CONTENT_SCOPES,
  CONTENT_WRITE_SCOPES,
  isAdminScope,
  isContentWriteScope,
  isKnownScope,
  scopeAllows,
} from "./api-scopes";

describe("api scopes", () => {
  it("groups are disjoint and all listed", () => {
    const all = [...CONTENT_SCOPES, ...CONTENT_WRITE_SCOPES, ...ADMIN_SCOPES];
    expect(new Set(all).size).toBe(all.length);
    expect(ALL_SCOPES).toEqual(all);
    expect(isAdminScope("orders:read")).toBe(true);
    expect(isAdminScope("articles:read")).toBe(false);
    expect(isContentWriteScope("articles:write")).toBe(true);
    expect(isKnownScope("products:write")).toBe(true);
    expect(isKnownScope("orders:delete")).toBe(false);
  });

  it("scope names are stable (other surfaces depend on them)", () => {
    expect([...ALL_SCOPES].sort()).toEqual(
      [
        "*:read",
        "articles:read",
        "articles:write",
        "categories:read",
        "customers:read",
        "discounts:read",
        "discounts:write",
        "fulfillments:write",
        "inventory:read",
        "inventory:write",
        "orders:read",
        "orders:write",
        "pages:read",
        "pages:write",
        "payments:write",
        "products:read",
        "products:write",
        "tags:read",
      ].sort(),
    );
  });

  it("*:read covers content reads only: never writes, never admin scopes", () => {
    for (const s of CONTENT_SCOPES.filter((x) => x !== "*:read")) {
      expect(scopeAllows(["*:read"], s)).toBe(true);
    }
    for (const s of [...CONTENT_WRITE_SCOPES, ...ADMIN_SCOPES]) {
      expect(scopeAllows(["*:read"], s), s).toBe(false);
    }
  });

  it("each explicit scope grants exactly itself (no write ⇒ read implication)", () => {
    expect(scopeAllows(["inventory:write"], "inventory:write")).toBe(true);
    expect(scopeAllows(["inventory:write"], "inventory:read")).toBe(false);
    expect(scopeAllows(["articles:write"], "articles:read")).toBe(false);
    expect(scopeAllows(["articles:read"], "articles:write")).toBe(false);
    expect(scopeAllows(["orders:read"], "customers:read")).toBe(false);
    expect(scopeAllows(["discounts:write"], "discounts:read")).toBe(false);
    expect(scopeAllows([], "orders:read")).toBe(false);
  });
});
