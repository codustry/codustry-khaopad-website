/**
 * Static files are served by Workers Assets without running the Worker,
 * so `_headers` (project root) is the only place their security headers come
 * from. It must carry the same headers, with the same values, that
 * hooks.server.ts puts on Worker responses.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../../", import.meta.url).pathname;

function parseHeadersFile(text: string): Map<string, Record<string, string>> {
  const rules = new Map<string, Record<string, string>>();
  let current: Record<string, string> | null = null;
  for (const raw of text.split("\n")) {
    if (raw.trim() === "" || raw.trim().startsWith("#")) continue;
    if (!/^\s/.test(raw)) {
      current = {};
      rules.set(raw.trim(), current);
      continue;
    }
    const i = raw.indexOf(":");
    if (current && i > 0) {
      current[raw.slice(0, i).trim()] = raw.slice(i + 1).trim();
    }
  }
  return rules;
}

function workerSecurityHeaders(): Record<string, string> {
  const src = readFileSync(`${root}src/hooks.server.ts`, "utf8");
  const block = src.match(
    /const SECURITY_HEADERS_STATIC[^{]*\{([\s\S]*?)\n\};/,
  );
  if (!block) throw new Error("SECURITY_HEADERS_STATIC not found");
  const out: Record<string, string> = {};
  for (const m of block[1].matchAll(/"([^"]+)":\s*"([^"]*)"/g)) {
    out[m[1]] = m[2];
  }
  return out;
}

describe("_headers", () => {
  const rules = parseHeadersFile(readFileSync(`${root}_headers`, "utf8"));

  it("has a catch-all rule", () => {
    expect(rules.has("/*")).toBe(true);
  });

  it("matches the Worker's security headers", () => {
    const expected = workerSecurityHeaders();
    expect(Object.keys(expected).length).toBeGreaterThanOrEqual(4);
    expect(rules.get("/*")).toEqual(expected);
  });
});
