import { describe, expect, it } from "vitest";
import {
  expandQuery,
  parseSynonymTerms,
  MAX_EXPANSIONS,
  MAX_TERMS_PER_GROUP,
} from "./synonyms";

describe("parseSynonymTerms", () => {
  it("splits on commas, semicolons and new lines, trimming each term", () => {
    expect(parseSynonymTerms("น้ำหอม, perfume;\nfragrance ")).toEqual([
      "น้ำหอม",
      "perfume",
      "fragrance",
    ]);
  });

  it("drops empties and case-insensitive duplicates, keeping the first", () => {
    expect(parseSynonymTerms("Perfume,, perfume , PERFUME, scent")).toEqual([
      "Perfume",
      "scent",
    ]);
  });

  it("collapses inner whitespace and NFC-normalises", () => {
    expect(parseSynonymTerms("eau   de\tparfum, éte")).toEqual([
      "eau de parfum",
      "éte",
    ]);
  });

  it("caps the group size", () => {
    const many = Array.from({ length: 40 }, (_, i) => `t${i}`).join(",");
    expect(parseSynonymTerms(many)).toHaveLength(MAX_TERMS_PER_GROUP);
  });
});

describe("expandQuery", () => {
  const groups = [
    ["น้ำหอม", "perfume", "fragrance"],
    ["tee", "t-shirt"],
    ["parfum", "eau de parfum", "edp"],
  ];

  it("returns the original first, then every other term of the group", () => {
    expect(expandQuery("perfume", groups)).toEqual([
      "perfume",
      "น้ำหอม",
      "fragrance",
    ]);
  });

  it("expands a Thai term found inside an unspaced Thai query", () => {
    expect(expandQuery("น้ำหอมกุหลาบ", groups)).toEqual([
      "น้ำหอมกุหลาบ",
      "perfumeกุหลาบ",
      "fragranceกุหลาบ",
    ]);
  });

  it("is case-insensitive and keeps the rest of the query", () => {
    expect(expandQuery("Rose PERFUME oil", groups)).toEqual([
      "Rose PERFUME oil",
      "Rose น้ำหอม oil",
      "Rose fragrance oil",
    ]);
  });

  it("matches Latin terms on word boundaries only", () => {
    expect(expandQuery("teepee", groups)).toEqual(["teepee"]);
    expect(expandQuery("white tee", groups)).toEqual([
      "white tee",
      "white t-shirt",
    ]);
  });

  it("prefers the longest overlapping term in a group", () => {
    expect(expandQuery("eau de parfum 50ml", groups)).toEqual([
      "eau de parfum 50ml",
      "parfum 50ml",
      "edp 50ml",
    ]);
  });

  it("returns only the query when nothing matches, and [] for blank", () => {
    expect(expandQuery("candle", groups)).toEqual(["candle"]);
    expect(expandQuery("   ", groups)).toEqual([]);
  });

  it("caps the fan-out", () => {
    const big = [Array.from({ length: 20 }, (_, i) => `word${i}`)];
    expect(expandQuery("word0", big)).toHaveLength(MAX_EXPANSIONS);
  });
});
