import { describe, expect, it } from "vitest";
import {
  buildLocation,
  lookupCandidates,
  normalizeFromPath,
  normalizeTarget,
  parseCsvRows,
  parseRedirectCsv,
  redirectsToCsv,
  shouldLogNotFound,
  validateRedirect,
} from "./redirects";

const LOCALES = ["en", "th"];

describe("normalizeFromPath", () => {
  it.each([
    ["/Old-Page/", "/old-page"],
    ["/a//b", "/a/b"],
    ["/promo?utm_source=x#top", "/promo"],
    ["https://shop.example/Sale/?x=1", "/sale"],
    ["/caf%C3%A9", "/café"],
    ["/", "/"],
  ])("%s → %s", (input, expected) => {
    expect(normalizeFromPath(input)).toBe(expected);
  });

  it.each(["", "old-page", "javascript:alert(1)", "/a b", "/%E0%A4%A"])(
    "rejects %j",
    (input) => {
      expect(normalizeFromPath(input)).toBeNull();
    },
  );
});

describe("normalizeTarget", () => {
  it("keeps paths with queries and strips a trailing slash", () => {
    expect(normalizeTarget("/th/sale/?ref=old")).toBe("/th/sale?ref=old");
    expect(normalizeTarget("/")).toBe("/");
  });
  it("accepts absolute http(s) URLs", () => {
    expect(normalizeTarget("https://example.com/x")).toBe(
      "https://example.com/x",
    );
  });
  it.each(["//evil.example/x", "javascript:alert(1)", "relative", "/a b"])(
    "rejects %j",
    (input) => {
      expect(normalizeTarget(input)).toBeNull();
    },
  );
});

describe("validateRedirect", () => {
  it("normalizes a valid row and defaults to 301", () => {
    expect(validateRedirect({ from: "/Old/", to: "/new" })).toEqual({
      ok: true,
      value: { fromPath: "/old", toPath: "/new", statusCode: 301 },
    });
  });
  it.each([
    [{ from: "/admin/users", to: "/x" }, "reserved_from"],
    [{ from: "/api/v1/x", to: "/x" }, "reserved_from"],
    [{ from: "/", to: "/x" }, "invalid_from"],
    [{ from: "/a", to: "nope" }, "invalid_to"],
    [{ from: "/a", to: "/A/" }, "same_path"],
    [{ from: "/a", to: "/b", statusCode: 307 }, "invalid_status"],
  ])("%j → %s", (input, error) => {
    expect(validateRedirect(input)).toEqual({ ok: false, error });
  });
  it("does not reserve paths that merely start with the same letters", () => {
    expect(validateRedirect({ from: "/administration", to: "/x" }).ok).toBe(
      true,
    );
  });
});

describe("lookupCandidates + buildLocation", () => {
  it("tries the exact path, then the locale-less remainder", () => {
    expect(lookupCandidates("/th/products/old", LOCALES)).toEqual([
      { fromPath: "/th/products/old", locale: null },
      { fromPath: "/products/old", locale: "th" },
    ]);
    expect(lookupCandidates("/products/old", LOCALES)).toEqual([
      { fromPath: "/products/old", locale: null },
    ]);
    // A bare locale root has no remainder to match.
    expect(lookupCandidates("/th", LOCALES)).toEqual([
      { fromPath: "/th", locale: null },
    ]);
  });

  it("re-applies the request locale to a locale-less target", () => {
    expect(buildLocation("/products/new", "th", "", LOCALES)).toBe(
      "/th/products/new",
    );
    expect(buildLocation("/", "th", "", LOCALES)).toBe("/th");
    // A target that already names a locale is kept as written.
    expect(buildLocation("/en/sale", "th", "", LOCALES)).toBe("/en/sale");
    expect(buildLocation("https://x.example/a", "th", "", LOCALES)).toBe(
      "https://x.example/a",
    );
  });

  it("carries the query string unless the target sets its own", () => {
    expect(buildLocation("/new", null, "?utm_source=a", LOCALES)).toBe(
      "/new?utm_source=a",
    );
    expect(buildLocation("/new?x=1", null, "?utm_source=a", LOCALES)).toBe(
      "/new?x=1",
    );
    expect(buildLocation("/new#top", null, "?a=1", LOCALES)).toBe(
      "/new?a=1#top",
    );
  });
});

describe("shouldLogNotFound", () => {
  it("skips admin, api, assets and well-known probes", () => {
    expect(shouldLogNotFound("/old-page")).toBe(true);
    expect(shouldLogNotFound("/admin/x")).toBe(false);
    expect(shouldLogNotFound("/api/x")).toBe(false);
    expect(shouldLogNotFound("/_app/immutable/x.js")).toBe(false);
    expect(shouldLogNotFound("/.well-known/security.txt")).toBe(false);
    expect(shouldLogNotFound(`/${"a".repeat(600)}`)).toBe(false);
  });
});

describe("CSV", () => {
  it("parses quoted fields, CRLF and a BOM", () => {
    expect(parseCsvRows('\uFEFFa,"b,c"\r\n"d ""q""",e\n')).toEqual([
      ["a", "b,c"],
      ['d "q"', "e"],
    ]);
  });

  it("imports with or without a header, last row per from path wins", () => {
    const withHeader = parseRedirectCsv(
      "Redirect from,Redirect to\n/a,/b\n/c,https://x.example/\n/a,/z,302\n",
    );
    expect(withHeader.errors).toEqual([]);
    expect(withHeader.valid).toEqual([
      { fromPath: "/a", toPath: "/z", statusCode: 302 },
      { fromPath: "/c", toPath: "https://x.example/", statusCode: 301 },
    ]);
    expect(parseRedirectCsv("/a,/b").valid).toHaveLength(1);
  });

  it("reports bad rows by line number", () => {
    const out = parseRedirectCsv(
      "from,to\n/ok,/fine\n/admin,/x\nbad,/x\n/s,/s\n",
    );
    expect(out.valid).toHaveLength(1);
    expect(out.errors).toEqual([
      { line: 3, error: "reserved_from" },
      { line: 4, error: "invalid_from" },
      { line: 5, error: "same_path" },
    ]);
  });

  it("round-trips its own export, including formula-looking cells", () => {
    const rows = [
      { fromPath: "/a", toPath: "/b?x=1,2", statusCode: 301 as const },
      {
        fromPath: "/c",
        toPath: "https://x.example/=sum",
        statusCode: 302 as const,
      },
    ];
    const csv = redirectsToCsv(rows);
    expect(csv.startsWith("from,to,status\r\n")).toBe(true);
    expect(parseRedirectCsv(csv).valid).toEqual(rows);
  });
});
