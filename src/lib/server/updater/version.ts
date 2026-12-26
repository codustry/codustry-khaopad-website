/**
 * Engine versions and release tags for the one-click updater.
 *
 * Release tags of codustry/khaopad are plain `vMAJOR.MINOR.PATCH`. The
 * updater only ever acts on a tag that passes {@link isValidReleaseTag}:
 * the tag ends up in a branch name and a workflow input, so the format is
 * the first line of defence against anything that is not a version.
 */
import pkg from "../../../../package.json" with { type: "json" };

/** The running engine version, inlined from package.json at build time. */
export const CURRENT_ENGINE_VERSION: string = pkg.version;

/** Exactly `v` + three dot-separated non-negative integers. */
export const RELEASE_TAG_PATTERN = /^v\d+\.\d+\.\d+$/;

/** Upper bound on a tag's length; real tags are ~7 characters. */
const MAX_TAG_LENGTH = 32;

export function isValidReleaseTag(tag: unknown): tag is string {
  return (
    typeof tag === "string" &&
    tag.length <= MAX_TAG_LENGTH &&
    RELEASE_TAG_PATTERN.test(tag)
  );
}

export type Version = readonly [number, number, number];

/**
 * Parse `1.2.3` or `v1.2.3`. Pre-release and build suffixes are not
 * release versions here and return null, as does anything that is not
 * three safe integers.
 */
export function parseVersion(input: string): Version | null {
  const m = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(input.trim());
  if (!m) return null;
  const parts = [Number(m[1]), Number(m[2]), Number(m[3])] as const;
  if (!parts.every(Number.isSafeInteger)) return null;
  return parts;
}

/**
 * Compare two versions: negative if a < b, 0 if equal, positive if a > b.
 * Throws on an unparseable input, so a bad value can never sort as
 * "newer" by accident.
 */
export function compareVersions(a: string, b: string): number {
  const va = parseVersion(a);
  const vb = parseVersion(b);
  if (!va || !vb) throw new Error(`Not a version: ${!va ? a : b}`);
  for (let i = 0; i < 3; i++) {
    if (va[i] !== vb[i]) return va[i]! - vb[i]!;
  }
  return 0;
}

/** True when `candidate` is a strictly newer version than `current`. */
export function isNewerVersion(candidate: string, current: string): boolean {
  if (!parseVersion(candidate) || !parseVersion(current)) return false;
  return compareVersions(candidate, current) > 0;
}

/** Branch the update workflow pushes for a tag. */
export function updateBranchFor(tag: string): string {
  if (!isValidReleaseTag(tag)) throw new Error("Invalid release tag");
  return `khaopad-update/${tag}`;
}
