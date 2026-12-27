import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { ADMIN_LOCALE_THRESHOLD } from "./admin-locale";
import {
  adminLocaleCoverage,
  adminMessageKeys,
  computeAdminLocales,
} from "./admin-locale-coverage";

/**
 * The admin language menu lists only locales whose admin strings are at
 * least 98% translated. A deployment that compiles a storefront-only
 * locale (for example `zh` with a few dozen admin keys) must not offer a
 * half-English admin.
 */
const ROOT = new URL("../../../", import.meta.url).pathname;

describe("admin locale coverage (this repo)", () => {
  const keys = adminMessageKeys(ROOT);
  const coverage = adminLocaleCoverage(ROOT);
  const menu = computeAdminLocales(ROOT);

  it("collects the admin key set from (admin) routes and admin components", () => {
    expect(keys.size).toBeGreaterThan(500);
    expect(keys.has("admin_locale_menu")).toBe(true);
    expect(keys.has("cms_profile_language")).toBe(true);
  });

  it("every locale in the menu is at or above the threshold", () => {
    for (const locale of menu) {
      expect(
        coverage[locale],
        `${locale} is in the admin menu at ${(coverage[locale] * 100).toFixed(1)}%`,
      ).toBeGreaterThanOrEqual(ADMIN_LOCALE_THRESHOLD);
    }
  });

  it("every locale under the threshold is left out", () => {
    for (const [locale, share] of Object.entries(coverage)) {
      if (share < ADMIN_LOCALE_THRESHOLD) expect(menu).not.toContain(locale);
    }
  });

  it("offers English and Thai", () => {
    expect(menu).toEqual(expect.arrayContaining(["en", "th"]));
  });

  it("is wired into the build and the menu", () => {
    const vite = readFileSync(join(ROOT, "vite.config.ts"), "utf8");
    expect(vite).toMatch(
      /__KP_ADMIN_LOCALES__: JSON\.stringify\(ADMIN_LOCALES\)/,
    );
    expect(vite).toMatch(/computeAdminLocales\(/);
  });
});

describe("admin locale coverage (fixture deployment with zh)", () => {
  const root = mkdtempSync(join(tmpdir(), "kp-admin-locales-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const keys = Array.from({ length: 200 }, (_, i) => `admin_k${i}`);
  const catalog = (n: number) =>
    Object.fromEntries(keys.slice(0, n).map((k) => [k, `t ${k}`]));

  mkdirSync(join(root, "project.inlang"), { recursive: true });
  mkdirSync(join(root, "messages"));
  mkdirSync(join(root, "src/routes/(admin)/admin"), { recursive: true });
  mkdirSync(join(root, "src/lib/components/admin"), { recursive: true });
  writeFileSync(
    join(root, "project.inlang/settings.json"),
    JSON.stringify({ baseLocale: "en", locales: ["en", "th", "zh"] }),
  );
  writeFileSync(join(root, "messages/en.json"), JSON.stringify(catalog(200)));
  writeFileSync(join(root, "messages/th.json"), JSON.stringify(catalog(197)));
  // 32 of 200: the storefront is translated, the admin is not.
  writeFileSync(
    join(root, "messages/zh.json"),
    JSON.stringify({ ...catalog(32), storefront_only: "店" }),
  );
  writeFileSync(
    join(root, "src/routes/(admin)/admin/+page.svelte"),
    keys
      .slice(0, 100)
      .map((k) => `{m.${k}()}`)
      .join("\n"),
  );
  writeFileSync(
    join(root, "src/lib/components/admin/Thing.svelte"),
    keys
      .slice(100)
      .map((k) => `{m.${k}()}`)
      .join("\n"),
  );

  it("hides the incomplete locale and keeps the complete ones", () => {
    expect(computeAdminLocales(root)).toEqual(["en", "th"]);
    expect(adminLocaleCoverage(root).zh).toBeCloseTo(0.16);
  });
});
