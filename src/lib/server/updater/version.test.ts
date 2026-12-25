import { describe, expect, it } from "vitest";
import {
  CURRENT_ENGINE_VERSION,
  compareVersions,
  isNewerVersion,
  isValidReleaseTag,
  parseVersion,
  updateBranchFor,
} from "./version";

describe("parseVersion", () => {
  it("parses with and without the v prefix", () => {
    expect(parseVersion("4.6.1")).toEqual([4, 6, 1]);
    expect(parseVersion("v10.0.12")).toEqual([10, 0, 12]);
  });

  it("rejects pre-releases, partial and junk versions", () => {
    for (const v of [
      "4.6",
      "4.6.1-rc.1",
      "4.6.1+build",
      "x.y.z",
      "",
      "v",
      "4.6.1.0",
    ]) {
      expect(parseVersion(v)).toBeNull();
    }
  });

  it("rejects integers too large to compare exactly", () => {
    expect(parseVersion("1.2.99999999999999999999")).toBeNull();
  });
});

describe("compareVersions", () => {
  it("orders numerically, not lexically", () => {
    expect(compareVersions("4.10.0", "4.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v4.6.1", "4.6.10")).toBeLessThan(0);
    expect(compareVersions("5.0.0", "4.99.99")).toBeGreaterThan(0);
    expect(compareVersions("v1.2.3", "1.2.3")).toBe(0);
  });

  it("throws rather than guessing on an invalid version", () => {
    expect(() => compareVersions("latest", "1.0.0")).toThrow();
  });

  it("isNewerVersion is strict and false for invalid input", () => {
    expect(isNewerVersion("v4.7.0", "4.6.1")).toBe(true);
    expect(isNewerVersion("v4.6.1", "4.6.1")).toBe(false);
    expect(isNewerVersion("v4.6.0", "4.6.1")).toBe(false);
    expect(isNewerVersion("nightly", "4.6.1")).toBe(false);
  });
});

describe("isValidReleaseTag", () => {
  it("accepts vX.Y.Z only", () => {
    expect(isValidReleaseTag("v4.6.1")).toBe(true);
    expect(isValidReleaseTag("v10.20.30")).toBe(true);
  });

  it("rejects anything that could smuggle shell, refs or paths", () => {
    for (const t of [
      "4.6.1",
      "v4.6",
      "v4.6.1-rc.1",
      "v4.6.1\n",
      " v4.6.1",
      "v4.6.1;rm -rf /",
      "v4.6.1$(id)",
      "v4.6.1`id`",
      "v1.2.3/../main",
      "refs/tags/v1.2.3",
      "V1.2.3",
      `v${"1".repeat(40)}.0.0`,
      "",
      null,
      undefined,
      42,
    ]) {
      expect(isValidReleaseTag(t), String(t)).toBe(false);
    }
  });

  it("builds the update branch name only from a valid tag", () => {
    expect(updateBranchFor("v4.7.0")).toBe("khaopad-update/v4.7.0");
    expect(() => updateBranchFor("v4.7.0;x")).toThrow();
  });
});

describe("CURRENT_ENGINE_VERSION", () => {
  it("is a plain release version", () => {
    expect(parseVersion(CURRENT_ENGINE_VERSION)).not.toBeNull();
  });
});
