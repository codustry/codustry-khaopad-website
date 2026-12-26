import { describe, expect, it } from "vitest";
import { localizedTitle } from "./localized-title";

describe("localizedTitle", () => {
  const l = { en: { title: "Indigo scarves" }, th: { title: "ผ้าพันคอคราม" } };

  it("prefers the admin locale", () => {
    expect(localizedTitle(l, "th", "slug")).toBe("ผ้าพันคอคราม");
    expect(localizedTitle(l, "en", "slug")).toBe("Indigo scarves");
  });

  it("falls back to the other locale, then the fallback", () => {
    expect(localizedTitle({ en: { title: "Only EN" } }, "th", "s")).toBe(
      "Only EN",
    );
    expect(localizedTitle({ th: { title: " " } }, "en", "s")).toBe("s");
  });
});

describe("localizedTitle without a fallback (shop records)", () => {
  it("returns undefined when no locale has a title", () => {
    expect(localizedTitle(null, "th")).toBeUndefined();
    expect(localizedTitle({}, "th")).toBeUndefined();
    expect(
      localizedTitle({ th: { title: " " }, en: null }, "th"),
    ).toBeUndefined();
  });

  it("goes locale, then English, then Thai, then any other", () => {
    expect(
      localizedTitle({ en: { title: "EN" }, th: { title: "TH" } }, "th"),
    ).toBe("TH");
    expect(
      localizedTitle({ th: { title: "" }, en: { title: "EN" } }, "th"),
    ).toBe("EN");
    expect(
      localizedTitle({ th: { title: "TH" }, ja: { title: "JA" } }, "en"),
    ).toBe("TH");
    expect(localizedTitle({ ja: { title: " JA " } }, "en")).toBe("JA");
  });
});
