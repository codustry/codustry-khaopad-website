import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { apiCacheHeaders } from "$lib/server/api-auth";

/**
 * A response to an `Authorization` request marked `Cache-Control:
 * public` may be stored by a shared cache and replayed to callers
 * without a key (RFC 9111 §3.5). Key-gated endpoints use
 * apiCacheHeaders() instead.
 */
const ROOT = new URL(".", import.meta.url).pathname;

function serverFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return serverFiles(path);
    return name === "+server.ts" ? [path] : [];
  });
}

describe("key-gated public API cache headers", () => {
  it("apiCacheHeaders is private and varies on Authorization", () => {
    expect(apiCacheHeaders(60)).toEqual({
      "cache-control": "private, max-age=60",
      vary: "Authorization",
    });
  });

  it("no endpoint that calls authenticate() sends Cache-Control: public", () => {
    const gated = serverFiles(ROOT).filter((f) =>
      readFileSync(f, "utf8").includes("authenticate("),
    );
    expect(gated.length).toBeGreaterThan(5);
    for (const file of gated) {
      expect(readFileSync(file, "utf8"), file).not.toMatch(/["']public,/);
    }
  });
});
