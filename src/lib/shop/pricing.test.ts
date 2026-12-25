import { describe, expect, it } from "vitest";
import { fromGrams, marginOf, toGrams } from "./pricing";

describe("marginOf", () => {
  it("computes profit and margin to one decimal", () => {
    expect(marginOf(45000, 18000)).toEqual({
      profitSatang: 27000,
      marginPercent: 60,
    });
    expect(marginOf(30000, 10000)).toEqual({
      profitSatang: 20000,
      marginPercent: 66.7,
    });
  });

  it("allows a zero cost and reports a loss as a negative margin", () => {
    expect(marginOf(10000, 0)).toEqual({
      profitSatang: 10000,
      marginPercent: 100,
    });
    expect(marginOf(10000, 12500)).toEqual({
      profitSatang: -2500,
      marginPercent: -25,
    });
  });

  it("is null when a figure is missing or the price is not positive", () => {
    expect(marginOf(null, 100)).toBeNull();
    expect(marginOf(100, null)).toBeNull();
    expect(marginOf(0, 0)).toBeNull();
    expect(marginOf(100, -1)).toBeNull();
  });
});

describe("toGrams / fromGrams", () => {
  it("converts kg and g to whole grams", () => {
    expect(toGrams("250", "g")).toBe(250);
    expect(toGrams("1.25", "kg")).toBe(1250);
    expect(toGrams("0.5", "g")).toBe(1);
    expect(toGrams(" ", "kg")).toBeNull();
  });

  it("rejects junk, negatives and absurd weights", () => {
    expect(toGrams("abc", "g")).toBeUndefined();
    expect(toGrams("-1", "g")).toBeUndefined();
    expect(toGrams("1,000", "g")).toBeUndefined();
    expect(toGrams("1001", "kg")).toBeUndefined();
  });

  it("shows whole kilograms in kg and everything else in g", () => {
    expect(fromGrams(null)).toEqual({ value: "", unit: "g" });
    expect(fromGrams(250)).toEqual({ value: "250", unit: "g" });
    expect(fromGrams(1500)).toEqual({ value: "1.5", unit: "kg" });
    expect(fromGrams(1255)).toEqual({ value: "1255", unit: "g" });
  });
});
