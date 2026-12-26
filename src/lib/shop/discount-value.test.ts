import { describe, it, expect } from "vitest";
import { discountValueText } from "./discount-value";
import { formatMoney } from "$lib/i18n/format";

const row = (r: Partial<Parameters<typeof discountValueText>[0]>) => ({
  engineVersion: 1,
  kind: "percent",
  valuePercent: null,
  valueSatang: null,
  ...r,
});

describe("discountValueText", () => {
  it("shows a legacy percent or fixed value", () => {
    expect(discountValueText(row({ valuePercent: 10 }), "th")).toBe("10%");
    expect(
      discountValueText(
        row({ kind: "fixed_satang", valueSatang: 15000 }),
        "th",
      ),
    ).toBe(formatMoney(15000, "th"));
  });

  it("shows a dash for free shipping", () => {
    expect(discountValueText(row({ kind: "free_shipping" }), "th")).toBe("—");
  });

  it("shows the real value of a single-value v2 promotion", () => {
    expect(
      discountValueText(row({ engineVersion: 2, valuePercent: 15 }), "th"),
    ).toBe("15%");
    expect(
      discountValueText(
        row({ engineVersion: 2, kind: "fixed_satang", valueSatang: 5000 }),
        "en",
      ),
    ).toBe(formatMoney(5000, "en"));
  });

  it("shows a dash for a v2 promotion with no single value (tiers, BXGY)", () => {
    expect(
      discountValueText(row({ engineVersion: 2, valuePercent: 0 }), "th"),
    ).toBe("—");
    expect(discountValueText(row({ engineVersion: 2 }), "th")).toBe("—");
  });
});
