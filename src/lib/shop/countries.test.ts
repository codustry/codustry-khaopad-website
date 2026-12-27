import { describe, expect, it } from "vitest";
import {
  COUNTRY_CODES,
  DEFAULT_COUNTRY,
  countryName,
  countryOptions,
} from "./countries";

describe("countryOptions", () => {
  it("lists Thailand first and defaults to it", () => {
    expect(DEFAULT_COUNTRY).toBe("TH");
    for (const locale of ["en", "th"]) {
      expect(countryOptions(locale)[0]?.code).toBe("TH");
    }
  });

  it("names countries in the shopper's language", () => {
    const th = countryOptions("th").find((c) => c.code === "TH")?.name;
    const en = countryOptions("en").find((c) => c.code === "TH")?.name;
    expect(en).toBe("Thailand");
    expect(th).toBe("ไทย");
  });

  it("covers every code once, all two uppercase letters", () => {
    expect(new Set(COUNTRY_CODES).size).toBe(COUNTRY_CODES.length);
    expect(COUNTRY_CODES.every((c) => /^[A-Z]{2}$/.test(c))).toBe(true);
    expect(countryOptions("en")).toHaveLength(COUNTRY_CODES.length);
  });
});

describe("countryName", () => {
  it("names a code in the page language", () => {
    expect(countryName("TH", "en")).toBe("Thailand");
    expect(countryName("th", "th")).toBe("ไทย");
  });

  it("returns an unknown code unchanged", () => {
    expect(countryName("", "en")).toBe("");
    expect(countryName("not-a-code", "en")).toBe("NOT-A-CODE");
  });
});
