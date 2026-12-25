import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * Cookieless public HTML is edge-cached by URL and served to every
 * visitor (see $lib/server/http/cache-policy.ts), so the layout must not
 * render one visitor's consent into it. Consent is read in the browser.
 */
const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url).pathname, "utf8");
const strip = (s: string) =>
  s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");

describe("public layout is cache-safe", () => {
  const server = strip(read("./+layout.server.ts"));
  const layout = read("./+layout.svelte");

  it("does not read the consent cookie on the server", () => {
    expect(server).not.toContain("CONSENT_COOKIE");
    expect(server).not.toContain("parseConsent");
    expect(server).not.toMatch(/\bconsent\b/);
  });

  it("reads consent from document.cookie after mount", () => {
    expect(layout).toContain("readConsentCookie(document.cookie)");
    expect(layout).not.toContain("data.consent");
  });

  it("loads the Web Analytics beacon client-side, gated on consent", () => {
    expect(layout).toContain("loadAnalyticsBeacon(document");
    expect(layout).not.toContain("<script\n\t\tdefer");
  });

  it("asks for the beacon's CSP origins only when a token is set", () => {
    expect(server).toMatch(
      /siteSettings\?\.cfaToken \? CLOUDFLARE_WEB_ANALYTICS_CSP : null/,
    );
    // Pixel origins likewise only for destinations with an id.
    expect(server).toMatch(
      /pixelCsp\(pixelConfigFromSettings\(siteSettings\)\)/,
    );
  });
});
