import { describe, expect, it } from "vitest";
import { countdownText } from "./slip-client";

describe("countdownText", () => {
  const t0 = Date.UTC(2026, 11, 25, 12, 0, 0);
  it("hours, minutes and seconds", () => {
    expect(countdownText(t0 + (23 * 3600 + 5 * 60 + 9) * 1000, t0)).toBe(
      "23:05:09",
    );
  });
  it("under an hour drops the hour", () => {
    expect(countdownText(t0 + (4 * 60 + 7) * 1000, t0)).toBe("4:07");
  });
  it("passed or now → null", () => {
    expect(countdownText(t0, t0)).toBeNull();
    expect(countdownText(t0 - 1000, t0)).toBeNull();
  });
});
