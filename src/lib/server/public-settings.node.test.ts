import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SiteSettings } from "$lib/server/content/types";
import { PUBLIC_SETTING_KEYS, publicSiteSettings } from "./public-settings";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url).pathname, "utf8");

describe("publicSiteSettings (public layout whitelist)", () => {
  const full = {
    siteName: "Example",
    defaultLocale: "en",
    supportedLocales: ["en", "th"],
    cfaToken: "cfa-token",
    themePrimaryColor: "#112233",
    themeLogoMediaId: "m1",
    enabledPlugins: ["shop"],
    shopNotifyEmail: "owner@example.com",
    merchantTaxId: "0105555555555",
    merchantLegalName: "Example Co",
    "newsletter.resendKey": "re_SECRETKEY123",
    "newsletter.senderAddress": "Site <hello@example.com>",
    telemetryEnabled: true,
    commentsEnabled: true,
  } as unknown as SiteSettings;

  it("keeps only whitelisted keys", () => {
    const out = publicSiteSettings(full)!;
    for (const k of Object.keys(out)) {
      expect(PUBLIC_SETTING_KEYS as readonly string[]).toContain(k);
    }
    expect(out).toEqual({
      siteName: "Example",
      defaultLocale: "en",
      supportedLocales: ["en", "th"],
      cfaToken: "cfa-token",
      themePrimaryColor: "#112233",
      themeLogoMediaId: "m1",
    });
  });

  it("never serialises secrets or operator details", () => {
    const json = JSON.stringify(publicSiteSettings(full));
    for (const secret of [
      "re_SECRETKEY123",
      "owner@example.com",
      "0105555555555",
      "Example Co",
      "hello@example.com",
      "newsletter",
    ]) {
      expect(json).not.toContain(secret);
    }
  });

  it("drops non-string values and passes null through", () => {
    expect(
      publicSiteSettings({ siteName: 42 } as unknown as SiteSettings),
    ).toEqual({});
    expect(publicSiteSettings(null)).toBeNull();
  });

  it("covers every siteSettings key the public layout and error page read", () => {
    const used = new Set<string>();
    for (const file of [
      "../../routes/(www)/+layout.svelte",
      "../../routes/(www)/+error.svelte",
    ]) {
      for (const m of read(file).matchAll(/siteSettings\??\.(\w+)/g)) {
        used.add(m[1]);
      }
    }
    expect(used.size).toBeGreaterThan(0);
    for (const k of used) {
      expect(PUBLIC_SETTING_KEYS as readonly string[], k).toContain(k);
    }
  });

  it("the public layout load returns the whitelisted settings, not the raw map", () => {
    const src = read("../../routes/(www)/+layout.server.ts");
    expect(src).toContain("siteSettings: publicSiteSettings(siteSettings)");
    expect(src).not.toMatch(/^\s*siteSettings,\s*$/m);
  });
});
