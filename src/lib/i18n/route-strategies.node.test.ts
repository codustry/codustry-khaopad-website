import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { ADMIN_ROUTE_STRATEGIES } from "./route-strategies";

/**
 * Client-side, Paraglide's `url` strategy mapped every unprefixed path —
 * including /admin/* — to English, so after hydration a Thai admin was
 * switched back to English and the cookie rewritten to `en`. The admin
 * must resolve cookie-first on the client too.
 */
describe("admin route strategies", () => {
  it("make /admin and /admin/* cookie-first, never url", () => {
    const matches = ADMIN_ROUTE_STRATEGIES.map((r) => r.match);
    expect(matches).toContain("/admin");
    expect(matches).toContain("/admin/:path(.*)?");
    for (const r of ADMIN_ROUTE_STRATEGIES) {
      expect(r.strategy[0]).toBe("cookie");
      expect(r.strategy).not.toContain("url");
    }
  });

  it("are wired into the Paraglide Vite plugin", () => {
    const vite = readFileSync(
      new URL("../../../vite.config.ts", import.meta.url),
      "utf8",
    );
    expect(vite).toMatch(/routeStrategies:\s*ADMIN_ROUTE_STRATEGIES/);
    // The public site keeps URL-first resolution.
    expect(vite).toMatch(/strategy:\s*\["url", "cookie", "baseLocale"\]/);
  });
});
