import { describe, expect, it } from "vitest";
import { initials } from "./initials";

describe("initials", () => {
  it("skips Thai leading vowels", () => {
    expect(initials("ณัฐ เจ้าของร้าน")).toBe("ณจ");
    expect(initials("ไพลิน แสงทอง")).toBe("พส");
    expect(initials("โชติ ใจดี")).toBe("ชจ");
  });

  it("uppercases Latin initials and falls back to ?", () => {
    expect(initials("ada lovelace")).toBe("AL");
    expect(initials("  ")).toBe("?");
  });
});
