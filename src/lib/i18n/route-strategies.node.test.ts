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
  it("make /admin and /admin/* cookie-first (the admin's own cookie), never url", () => {
    const matches = ADMIN_ROUTE_STRATEGIES.map((r) => r.match);
    expect(matches).toContain("/admin");
    expect(matches).toContain("/admin/:path(.*)?");
    for (const r of ADMIN_ROUTE_STRATEGIES) {
      // `custom-adminCookie` reads KP_ADMIN_LOCALE. The built-in
      // "cookie" strategy reads PARAGLIDE_LOCALE, which the storefront
      // writes, so it must not be used here.
      expect(r.strategy[0]).toBe("custom-adminCookie");
      expect(r.strategy).not.toContain("cookie");
      expect(r.strategy).not.toContain("url");
    }
  });

  it("register the custom strategy, reading KP_ADMIN_LOCALE", () => {
    const client = readFileSync(
      new URL("./admin-locale-client.ts", import.meta.url),
      "utf8",
    );
    expect(client).toMatch(/defineCustomClientStrategy\(ADMIN_COOKIE_STRATEGY/);
    expect(client).toMatch(
      /readCookie\(document\.cookie, ADMIN_LOCALE_COOKIE\)/,
    );
    const layout = readFileSync(
      new URL("../../routes/(admin)/admin/+layout.svelte", import.meta.url),
      "utf8",
    );
    expect(layout).toMatch(/import '\$lib\/i18n\/admin-locale-client';/);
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
