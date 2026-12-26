import { describe, it, expect } from "vitest";
import { MAX_PAGE, pageCount, pageHref, parsePage } from "./pagination";

describe("parsePage", () => {
  it("accepts positive integers", () => {
    expect(parsePage("1")).toBe(1);
    expect(parsePage("3")).toBe(3);
    expect(parsePage(" 7 ")).toBe(7);
  });
  it("falls back to 1 for junk, zero and negatives", () => {
    for (const v of [null, undefined, "", "0", "-2", "1.5", "abc", "1e3"]) {
      expect(parsePage(v)).toBe(1);
    }
  });
  it("clamps huge values", () => {
    expect(parsePage("99999999999")).toBe(MAX_PAGE);
  });
});

describe("pageCount", () => {
  it("rounds up and is never below 1", () => {
    expect(pageCount(0, 20)).toBe(1);
    expect(pageCount(20, 20)).toBe(1);
    expect(pageCount(21, 20)).toBe(2);
    expect(pageCount(51, 50)).toBe(2);
  });
});

describe("pageHref", () => {
  it("keeps other params and drops page=1", () => {
    expect(pageHref("status=draft&page=2", 3)).toBe("?status=draft&page=3");
    expect(pageHref("status=draft&page=2", 1)).toBe("?status=draft");
    expect(pageHref("", 1)).toBe("?");
  });
});
