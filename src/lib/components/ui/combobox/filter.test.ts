import { describe, expect, it } from "vitest";
import { filterOptions, normalizeForSearch } from "./filter";

const opts = [
  { label: "Canvas Tote Bag" },
  { label: "Café Latte Mug", keywords: ["MUG-01"] },
  { label: "Tote Organiser" },
  { label: "กาแฟดอยช้าง" },
  { label: "ชาไทย" },
];

describe("normalizeForSearch", () => {
  it("lower-cases and strips Latin accents", () => {
    expect(normalizeForSearch("  Café ")).toBe("cafe");
  });

  it("keeps Thai vowels and tone marks", () => {
    expect(normalizeForSearch("กาแฟดอยช้าง")).toBe(
      "กาแฟดอยช้าง".normalize("NFC"),
    );
  });
});

describe("filterOptions", () => {
  it("returns everything for an empty query, in order", () => {
    expect(filterOptions(opts, "  ")).toEqual(opts);
  });

  it("matches every term in any order", () => {
    expect(filterOptions(opts, "bag canvas").map((o) => o.label)).toEqual([
      "Canvas Tote Bag",
    ]);
  });

  it("is accent-insensitive and searches keywords", () => {
    expect(filterOptions(opts, "cafe").map((o) => o.label)).toEqual([
      "Café Latte Mug",
    ]);
    expect(filterOptions(opts, "mug-01").map((o) => o.label)).toEqual([
      "Café Latte Mug",
    ]);
  });

  it("ranks prefix matches first, then keeps original order", () => {
    expect(filterOptions(opts, "tote").map((o) => o.label)).toEqual([
      "Tote Organiser",
      "Canvas Tote Bag",
    ]);
  });

  it("matches Thai as a substring", () => {
    expect(filterOptions(opts, "ดอย").map((o) => o.label)).toEqual([
      "กาแฟดอยช้าง",
    ]);
    expect(filterOptions(opts, "ไทย").map((o) => o.label)).toEqual(["ชาไทย"]);
  });
});
