import { describe, expect, it } from "vitest";
import {
  buildMediaKey,
  cdnUrlForKey,
  normalizeCdnBaseUrl,
  normalizeKeyPrefix,
} from "./keys";

describe("media key prefix", () => {
  it("default (unset/empty) keeps today's key", () => {
    expect(buildMediaKey(undefined, "abc", "a.png")).toBe("media/abc/a.png");
    expect(buildMediaKey("", "abc", "a.png")).toBe("media/abc/a.png");
    expect(normalizeKeyPrefix(null)).toBe("");
  });

  it("applies the prefix with exactly one slash before media/", () => {
    for (const p of ["website", "website/", "website//", "/website/"]) {
      expect(buildMediaKey(p, "abc", "a.png")).toBe("website/media/abc/a.png");
    }
    expect(buildMediaKey("a/b/", "x", "f.jpg")).toBe("a/b/media/x/f.jpg");
  });
});

describe("CDN public URL", () => {
  it("is null when unset or blank (legacy /api/media behaviour)", () => {
    expect(cdnUrlForKey(undefined, "media/a/b.png")).toBeNull();
    expect(cdnUrlForKey("  ", "media/a/b.png")).toBeNull();
    expect(normalizeCdnBaseUrl("")).toBeNull();
  });

  it("joins base and stored key, trimming trailing slashes", () => {
    for (const b of [
      "https://cdn.kinetic.co.th",
      "https://cdn.kinetic.co.th/",
      "https://cdn.kinetic.co.th///",
    ]) {
      expect(cdnUrlForKey(b, "website/media/id/f.png")).toBe(
        "https://cdn.kinetic.co.th/website/media/id/f.png",
      );
    }
  });
});
