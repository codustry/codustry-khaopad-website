import { afterEach, describe, expect, it } from "vitest";
import {
  MAX_PAGE,
  parseFilters,
  parseFindQuery,
  parsePopulate,
} from "./params";
import { QueryError } from "./types";

const proto = Object.prototype as Record<string, unknown>;

afterEach(() => {
  // If a regression ever pollutes, don't let it leak into other tests.
  for (const k of ["populate", "$eq", "a", "b", "x"]) delete proto[k];
});

describe("query params prototype pollution", () => {
  it("parseFindQuery with __proto__ refuses and leaves Object.prototype clean", () => {
    const url = new URL(
      "https://x.example/api/public/content/articles?populate=__proto__.a.b&filters[__proto__][$eq]=x",
    );
    let err: unknown;
    try {
      parseFindQuery(url);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(QueryError);
    expect((err as QueryError).code).toBe("INVALID_KEY");
    expect(({} as Record<string, unknown>).populate).toBeUndefined();
    expect(({} as Record<string, unknown>).$eq).toBeUndefined();
    expect(({} as Record<string, unknown>).a).toBeUndefined();
  });

  it("refuses each reserved populate segment at any depth", () => {
    for (const raw of [
      "__proto__",
      "__proto__.a.b",
      "category.__proto__",
      "constructor.prototype.x",
      "tags,prototype",
    ]) {
      expect(() => parsePopulate(raw)).toThrow(QueryError);
    }
    expect(({} as Record<string, unknown>).populate).toBeUndefined();
  });

  it("refuses reserved filter fields", () => {
    for (const key of [
      "filters[__proto__][$eq]",
      "filters[constructor][$eq]",
      "filters[prototype]",
      "filters[__proto__]",
    ]) {
      expect(() => parseFilters(new URLSearchParams([[key, "x"]]))).toThrow(
        QueryError,
      );
    }
    expect(({} as Record<string, unknown>).$eq).toBeUndefined();
    expect(({} as Record<string, unknown>).x).toBeUndefined();
  });

  it("builds prototype-less trees", () => {
    const pop = parsePopulate("category.parent,tags")!;
    expect(Object.getPrototypeOf(pop)).toBeNull();
    expect(pop.tags).toBe(true);
    const node = pop.category as { populate: Record<string, unknown> };
    expect(Object.getPrototypeOf(node.populate)).toBeNull();
    expect(node.populate.parent).toBe(true);

    const f = parseFilters(
      new URLSearchParams(
        "filters[status][$eq]=published&filters[id][$in]=a&filters[id][$in]=b",
      ),
    )!;
    expect(Object.getPrototypeOf(f)).toBeNull();
    expect(f.status).toEqual({ $eq: "published" });
    expect(f.id).toEqual({ $in: ["a", "b"] });
  });

  it("does not mistake inherited names for existing entries", () => {
    // `toString` is inherited on a normal object; it must be a fresh key.
    const pop = parsePopulate("toString.a")!;
    expect(pop.toString).toEqual({ populate: { a: true } });
    const f = parseFilters(new URLSearchParams("filters[toString][$eq]=1"))!;
    expect(f.toString).toEqual({ $eq: 1 });
  });

  it("still parses populate=*", () => {
    expect(parsePopulate("*")).toEqual({ "*": true });
  });
});

describe("?page= bounds", () => {
  const page = (q: string) =>
    parseFindQuery(new URL(`https://x.example/api?${q}`)).page;

  it("keeps the lenient defaults for missing, zero and junk values", () => {
    expect(page("")).toBe(1);
    expect(page("page=")).toBe(1);
    expect(page("page=0")).toBe(1);
    expect(page("page=abc")).toBe(1);
    expect(page("page=3")).toBe(3);
    expect(page(`page=${MAX_PAGE}`)).toBe(MAX_PAGE);
  });

  it("refuses non-finite and oversized pages with INVALID_PARAM", () => {
    for (const raw of ["Infinity", "-Infinity", "1e20", String(MAX_PAGE + 1)]) {
      let err: unknown;
      try {
        page(`page=${raw}`);
      } catch (e) {
        err = e;
      }
      expect(err, raw).toBeInstanceOf(QueryError);
      expect((err as QueryError).code).toBe("INVALID_PARAM");
    }
  });
});
