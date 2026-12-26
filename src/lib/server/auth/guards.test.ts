import { describe, expect, it } from "vitest";
import {
  HSTS_VALUE,
  httpsRedirectTarget,
  isBlockedAdminWrite,
  isOtpBlockedForRole,
  isPublicSignUpPath,
  isValidAvatarUrl,
  signUpClosedResponse,
} from "./guards";

describe("isPublicSignUpPath", () => {
  it("matches every sign-up endpoint and cosmetic variants", () => {
    for (const p of [
      "/api/auth/sign-up/email",
      "/api/auth/sign-up/email/",
      "/api/auth/sign-up",
      "/api/auth//sign-up/email",
      "/api/auth/SIGN-UP/email",
      "/api/auth/sign%2Dup/email",
    ]) {
      expect(isPublicSignUpPath(p), p).toBe(true);
    }
  });

  it("leaves the other auth endpoints alone", () => {
    for (const p of [
      "/api/auth/sign-in/email",
      "/api/auth/sign-in/email-otp",
      "/api/auth/email-otp/send-verification-otp",
      "/api/auth/get-session",
      "/api/auth/sign-out",
      "/api/auth/sign-upx",
    ]) {
      expect(isPublicSignUpPath(p), p).toBe(false);
    }
  });

  it("answers 403 JSON that is never cached", async () => {
    const res = signUpClosedResponse();
    expect(res.status).toBe(403);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(((await res.json()) as { code: string }).code).toBe(
      "SIGN_UP_DISABLED",
    );
  });
});

describe("isOtpBlockedForRole", () => {
  it("blocks every staff role", () => {
    for (const r of ["author", "editor", "admin", "super_admin"]) {
      expect(isOtpBlockedForRole(r), r).toBe(true);
    }
  });

  it("allows customers and unknown addresses (first-time OTP sign-up)", () => {
    expect(isOtpBlockedForRole("customer")).toBe(false);
    expect(isOtpBlockedForRole(null)).toBe(false);
    expect(isOtpBlockedForRole(undefined)).toBe(false);
  });
});

describe("isValidAvatarUrl", () => {
  it("accepts blank (clears) and https URLs", () => {
    for (const v of [null, undefined, "", "https://cdn.example.com/a.png"]) {
      expect(isValidAvatarUrl(v), String(v)).toBe(true);
    }
  });

  it("rejects other schemes, junk, non-strings and oversized values", () => {
    for (const v of [
      "http://example.com/a.png",
      "javascript:alert(1)",
      "data:image/svg+xml,<svg/>",
      "//example.com/a.png",
      "https://",
      42,
      { url: "https://x" },
      `https://example.com/${"a".repeat(2100)}`,
    ]) {
      expect(isValidAvatarUrl(v), String(v).slice(0, 40)).toBe(false);
    }
  });
});

describe("isBlockedAdminWrite", () => {
  const customer = { role: "customer" as const };
  const author = { role: "author" as const };

  it("blocks non-GET admin requests from customers and anonymous users", () => {
    for (const user of [customer, null, undefined]) {
      expect(isBlockedAdminWrite("POST", "/admin/articles/new", user)).toBe(
        true,
      );
      expect(isBlockedAdminWrite("DELETE", "/admin/media", user)).toBe(true);
    }
  });

  it("lets staff through", () => {
    expect(isBlockedAdminWrite("POST", "/admin/articles/new", author)).toBe(
      false,
    );
  });

  it("never blocks reads", () => {
    expect(isBlockedAdminWrite("GET", "/admin/articles", customer)).toBe(false);
    expect(isBlockedAdminWrite("HEAD", "/admin/articles", null)).toBe(false);
  });

  it("keeps the pre-auth pages and invitation links open", () => {
    for (const p of [
      "/admin/login",
      "/admin/signup",
      "/admin/signup/",
      "/admin/forgot-password",
      "/admin/reset-password",
      "/admin/invite/abc123",
    ]) {
      expect(isBlockedAdminWrite("POST", p, null), p).toBe(false);
    }
  });

  it("ignores paths outside /admin", () => {
    expect(isBlockedAdminWrite("POST", "/api/shop/cart", null)).toBe(false);
    expect(isBlockedAdminWrite("POST", "/administrator", null)).toBe(false);
  });
});

describe("httpsRedirectTarget", () => {
  it("redirects plain http on a real host", () => {
    expect(
      httpsRedirectTarget(new URL("http://example.com/a?b=1"), false),
    ).toBe("https://example.com/a?b=1");
    expect(httpsRedirectTarget(new URL("http://example.com:80/"), false)).toBe(
      "https://example.com/",
    );
  });

  it("does nothing for https, dev, or local hosts", () => {
    expect(httpsRedirectTarget(new URL("https://example.com/"), false)).toBe(
      null,
    );
    expect(httpsRedirectTarget(new URL("http://example.com/"), true)).toBe(
      null,
    );
    for (const u of [
      "http://localhost:8787/",
      "http://127.0.0.1:8787/",
      "http://[::1]:8787/",
      "http://192.168.1.20:8787/",
      "http://app.localhost/",
    ]) {
      expect(httpsRedirectTarget(new URL(u), false), u).toBe(null);
    }
  });

  it("uses a one-year HSTS policy without preload", () => {
    expect(HSTS_VALUE).toBe("max-age=31536000; includeSubDomains");
  });
});
