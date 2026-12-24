import { describe, expect, it } from "vitest";
import { orderLineTitle } from "./order-service";

describe("orderLineTitle", () => {
  it("uses the product name for the implicit Default variant", () => {
    expect(orderLineTitle("Celadon Rice Bowl", "Default")).toBe(
      "Celadon Rice Bowl",
    );
    expect(orderLineTitle("Celadon Rice Bowl", "default")).toBe(
      "Celadon Rice Bowl",
    );
    expect(orderLineTitle("Celadon Rice Bowl", "")).toBe("Celadon Rice Bowl");
  });

  it("joins product and a real variant", () => {
    expect(orderLineTitle("Linen Shirt", "Blue / M")).toBe(
      "Linen Shirt — Blue / M",
    );
  });

  it("falls back to the variant title, then Default", () => {
    expect(orderLineTitle(undefined, "Blue / M")).toBe("Blue / M");
    expect(orderLineTitle(null, null)).toBe("Default");
    expect(orderLineTitle("  ", "Default")).toBe("Default");
  });
});
