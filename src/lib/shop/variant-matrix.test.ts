import { describe, expect, it } from "vitest";
import {
  comboKey,
  comboTitle,
  parseComboKey,
  parseOptionValues,
  usableOptions,
  variantCombinations,
} from "./variant-matrix";

describe("parseOptionValues", () => {
  it("splits on commas and newlines, trims, drops blanks and duplicates", () => {
    expect(parseOptionValues("Natural, Indigo ,natural,,\nCharcoal")).toEqual([
      "Natural",
      "Indigo",
      "Charcoal",
    ]);
    expect(parseOptionValues("  ")).toEqual([]);
  });
});

describe("variantCombinations", () => {
  const options = [
    { name: "Colour", values: ["Natural", "Indigo"] },
    { name: "Size", values: ["S", "M", "L"] },
  ];

  it("returns every combination, first option varying slowest", () => {
    expect(variantCombinations(options)).toEqual([
      [0, 0],
      [0, 1],
      [0, 2],
      [1, 0],
      [1, 1],
      [1, 2],
    ]);
  });

  it("ignores options without a name or values", () => {
    expect(
      variantCombinations([
        { name: "", values: ["x"] },
        { name: "Size", values: [] },
      ]),
    ).toEqual([]);
    expect(usableOptions([{ name: "Size", values: ["S"] }])).toHaveLength(1);
  });

  it("titles a combination like title_cached", () => {
    expect(comboTitle(options, [1, 2])).toBe("Indigo / L");
  });
});

describe("combo keys", () => {
  it("round-trips, with 'default' for no options", () => {
    expect(comboKey([1, 0])).toBe("1-0");
    expect(parseComboKey("1-0")).toEqual([1, 0]);
    expect(comboKey([])).toBe("default");
    expect(parseComboKey("default")).toEqual([]);
  });

  it("rejects anything that is not a key", () => {
    for (const bad of ["", "a", "1-", "1--2", "1-2-3-4", "-1", "1.5"]) {
      expect(parseComboKey(bad)).toBeNull();
    }
  });
});
