import { describe, expect, it } from "vitest";
import { isDefaultVariant, lineTitle, variantLabel } from "./variant-label";

describe("variant labels", () => {
  it("hides the implicit Default variant", () => {
    expect(isDefaultVariant("Default")).toBe(true);
    expect(isDefaultVariant(" default ")).toBe(true);
    expect(isDefaultVariant(null)).toBe(true);
    expect(variantLabel("Default")).toBe("");
    expect(variantLabel("Red / M")).toBe("Red / M");
  });

  it("strips a trailing default suffix from line titles", () => {
    expect(lineTitle("Linen Kitchen Apron — Default")).toBe(
      "Linen Kitchen Apron",
    );
    expect(lineTitle("Teapot - default")).toBe("Teapot");
    expect(lineTitle("Tee — XL / Sand")).toBe("Tee — XL / Sand");
    expect(lineTitle("Default Blend Coffee")).toBe("Default Blend Coffee");
  });
});
