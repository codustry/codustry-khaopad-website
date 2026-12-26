import { describe, it, expect } from "vitest";
import {
  ARTICLE_STATUSES,
  isPartialLocalization,
  pickEnum,
  readPublishedAt,
} from "./editor-form";

describe("pickEnum", () => {
  it("accepts whitelisted values and falls back when absent", () => {
    expect(pickEnum("published", ARTICLE_STATUSES, "draft")).toBe("published");
    expect(pickEnum(null, ARTICLE_STATUSES, "draft")).toBe("draft");
    expect(pickEnum("", ARTICLE_STATUSES, "draft")).toBe("draft");
  });
  it("rejects anything else", () => {
    expect(pickEnum("bogus", ARTICLE_STATUSES, "draft")).toBeNull();
    expect(pickEnum("Published", ARTICLE_STATUSES, "draft")).toBeNull();
  });
});

describe("readPublishedAt", () => {
  it("applies the posted browser offset", () => {
    const f = new FormData();
    f.set("published_at_local", "2026-12-23T07:00");
    f.set("tz_offset", "-420");
    expect(readPublishedAt(f)).toEqual({
      ok: true,
      iso: "2026-12-23T00:00:00.000Z",
    });
  });
  it("flags garbage instead of throwing", () => {
    const f = new FormData();
    f.set("published_at_local", "not a date");
    expect(readPublishedAt(f)).toEqual({ ok: false });
  });
});

describe("isPartialLocalization", () => {
  it("is false when every field is empty or title+body are set", () => {
    expect(isPartialLocalization({ title: "", body: "" })).toBe(false);
    expect(isPartialLocalization({ title: "ก", body: "ข" })).toBe(false);
  });
  it("is true when only one of title/body is filled", () => {
    expect(isPartialLocalization({ title: "บทความ", body: "" })).toBe(true);
    expect(isPartialLocalization({ title: "", body: "เนื้อหา" })).toBe(true);
    expect(isPartialLocalization({ title: "บทความ", body: "   " })).toBe(true);
  });
  it("is true when only an auxiliary field is filled", () => {
    expect(
      isPartialLocalization({ title: "", body: "", others: ["excerpt"] }),
    ).toBe(true);
  });
});
