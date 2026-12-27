import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Structural guards for the 44px touch-target work. The real measurement
 * is scripts/admin-touch-audit.mjs (headless Chromium at 375px, in CI);
 * these pin the shared pieces it relies on, so a refactor that drops one
 * fails fast without a browser.
 */
const ROOT = new URL("../../../../", import.meta.url).pathname;
const read = (p: string) => readFileSync(ROOT + p, "utf8");

describe("shared Button", () => {
  const source = read("src/lib/components/ui/button/button.svelte");
  // Only the size variants: `default` is also a colour variant name.
  const button = source.slice(source.indexOf("size: {"));
  it.each(["default", "sm", "lg", "icon"])(
    "size %s is at least 44px tall on phones and dense only from md up",
    (size) => {
      const line = button.match(new RegExp(`\\b${size}: '([^']+)'`))?.[1];
      expect(line).toBeDefined();
      expect(line).toMatch(/(^| )h-1[12]( |$)/);
      expect(line).toMatch(/md:h-/);
      expect(line).not.toMatch(/(^| )sm:h-/);
    },
  );
});

describe("admin top bar on phones", () => {
  const layout = read("src/routes/(admin)/admin/+layout.svelte");
  it("hides view site, theme and language below md", () => {
    expect(layout).toMatch(
      /<div class="hidden[^"]*md:flex">[\s\S]*?<ThemeToggle \/>\s*<AdminLocaleToggle \/>\s*<\/div>/,
    );
  });
  it("shows the account menu instead", () => {
    expect(layout).toMatch(
      /<AccountMenu user=\{data\.user\} onLogout=\{logout\} \/>/,
    );
  });

  const menu = read("src/lib/components/admin/AccountMenu.svelte");
  it("account trigger is 44px, phone-only and findable by the audit", () => {
    expect(menu).toMatch(/data-account-menu-trigger/);
    expect(menu).toMatch(/h-11 w-11[^"]*md:hidden/);
  });
  it("holds theme, language, view site and sign out", () => {
    expect(menu).toMatch(/theme\.set\(/);
    expect(menu).toMatch(/<AdminLocaleToggle variant="list" \/>/);
    expect(menu).toMatch(/m\.admin_view_site\(\)/);
    expect(menu).toMatch(/m\.account_sign_out\(\)/);
  });
});

describe("checkbox rows", () => {
  const row = read("src/lib/components/admin/CheckboxRow.svelte");
  it("the label row is the 44px target and the input stays native", () => {
    // The row height is the kit token: 44px below md (app.css).
    expect(row).toMatch(/<label[\s\S]*?min-h-\[var\(--admin-row-h\)\]/);
    const css = read("src/app.css");
    expect(css).toMatch(/--admin-row-h: 2\.75rem;/);
    expect(row).toMatch(/type="checkbox"/);
    expect(row).toMatch(/role="switch"/);
  });
  it("payments settings use it instead of bare checkboxes", () => {
    const page = read("src/routes/(admin)/admin/shop/payments/+page.svelte");
    expect(page).not.toMatch(/type="checkbox"/);
    expect(page).toMatch(/<CheckboxRow/);
  });
});

describe("wide tables say they scroll", () => {
  it("DataTable fades the edge that has more columns", () => {
    const table = read("src/lib/components/admin/DataTable.svelte");
    expect(table).toMatch(/data-scroll-fade="end"/);
    expect(table).toMatch(/onscroll=\{updateFades\}/);
  });
});

describe("CI runs the browser audit", () => {
  it("ci.yml runs guard:touch", () => {
    const ci = read(".github/workflows/ci.yml");
    expect(ci).toMatch(/pnpm run guard:touch/);
  });
});
