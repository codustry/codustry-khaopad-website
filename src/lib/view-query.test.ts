import { describe, expect, it } from "vitest";
import { normaliseViewQuery } from "./view-query";

describe("normaliseViewQuery", () => {
  it("drops page and empty values and sorts keys", () => {
    expect(normaliseViewQuery("?q=&page=3&view=unpaid&payment=paid")).toBe(
      "payment=paid&view=unpaid",
    );
  });

  it("is order-independent, so a saved view matches the address bar", () => {
    expect(normaliseViewQuery("b=2&a=1")).toBe(
      normaliseViewQuery(new URLSearchParams("a=1&b=2")),
    );
  });

  it("is empty for an unfiltered list", () => {
    expect(normaliseViewQuery("page=2")).toBe("");
  });
});
