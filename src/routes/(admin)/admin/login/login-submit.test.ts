import { describe, expect, it } from "vitest";
import { loginFailureReason } from "./login-submit";

describe("loginFailureReason", () => {
  it("maps Better Auth's wrong-password code to 'invalid'", () => {
    expect(
      loginFailureReason(401, {
        code: "INVALID_EMAIL_OR_PASSWORD",
        message: "Invalid email or password",
      }),
    ).toBe("invalid");
  });

  it("treats any 401 as invalid credentials", () => {
    expect(loginFailureReason(401, null)).toBe("invalid");
  });

  it("maps 429 to rate_limited whatever the body says", () => {
    expect(loginFailureReason(429, { code: "INVALID_EMAIL_OR_PASSWORD" })).toBe(
      "rate_limited",
    );
  });

  it("maps an unverified email", () => {
    expect(loginFailureReason(403, { code: "EMAIL_NOT_VERIFIED" })).toBe(
      "unverified",
    );
  });

  it("falls back to unknown, never to the raw English message", () => {
    expect(loginFailureReason(500, { message: "Internal error" })).toBe(
      "unknown",
    );
  });
});
