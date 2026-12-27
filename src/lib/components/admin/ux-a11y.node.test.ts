import { describe, it, expect } from "vitest";
import { existsSync, readFileSync } from "node:fs";

/**
 * Structural guards for admin/storefront UX + accessibility fixes. There
 * is no DOM test environment in this repo, so these pin the wiring that a
 * browser check (axe, keyboard walk-through) verified.
 */
const ROOT = new URL("../../../../", import.meta.url).pathname;
const read = (p: string) => readFileSync(ROOT + p, "utf8");

describe("admin mobile drawer", () => {
  const layout = read("src/routes/(admin)/admin/+layout.svelte");
  it("closes after navigation", () => {
    expect(layout).toMatch(/afterNavigate\(\(\) => \{\s*mobileOpen = false;/);
  });
  it("traps focus, closes on Escape, and makes the page behind inert", () => {
    expect(layout).toMatch(
      /use:focusTrap=\{\{ onEscape: \(\) => \(mobileOpen = false\) \}\}/,
    );
    expect(layout).toMatch(/<main[^>]*inert=\{mobileOpen\}/);
    expect(layout).toMatch(/aria-expanded=\{mobileOpen\}/);
  });
});

describe("skip links", () => {
  it.each([
    "src/routes/(admin)/admin/+layout.svelte",
    "src/routes/(www)/+layout.svelte",
  ])("%s has a skip link to the main landmark", (file) => {
    const src = read(file);
    expect(src).toMatch(/href="#main-content"/);
    expect(src).toMatch(/<main id="main-content" tabindex="-1"/);
    expect(src.indexOf('href="#main-content"')).toBeLessThan(
      src.indexOf("<main"),
    );
  });
});

describe("editor focus and labels", () => {
  const editor = read("src/lib/components/editor/MarkdownEditor.svelte");
  it("gives the textarea an id (for <label for>) and a visible focus ring", () => {
    expect(editor).toMatch(/id=\{id \?\? name\}/);
    expect(editor).toMatch(/focus-within:ring-2/);
  });
  it("keeps Ctrl/Cmd+K for the link shortcut", () => {
    expect(editor).toMatch(/case 'k':[\s\S]*?e\.stopPropagation\(\);/);
  });
  it.each([
    "src/routes/(admin)/admin/articles/ArticleForm.svelte",
    "src/routes/(admin)/admin/pages/PageForm.svelte",
  ])("%s labels both body editors", (file) => {
    const src = read(file);
    expect(src).toMatch(/<label for="body_en"/);
    expect(src).toMatch(/<label for="body_th"/);
  });
  it("the command palette ignores a handled Ctrl/Cmd+K and restores focus", () => {
    const palette = read("src/lib/components/admin/CommandPalette.svelte");
    expect(palette).toMatch(/if \(event\.defaultPrevented\) return;/);
    expect(palette).toMatch(/returnFocus = document\.activeElement/);
  });
  it("the media picker manages focus", () => {
    const picker = read("src/lib/components/editor/MediaPicker.svelte");
    expect(picker).toMatch(/use:focusTrap=\{\{ onEscape: close \}\}/);
  });
});

describe("admin error page", () => {
  it("exists with a title and a way back", () => {
    const file = "src/routes/(admin)/admin/+error.svelte";
    expect(existsSync(ROOT + file)).toBe(true);
    const src = read(file);
    expect(src).toMatch(/<svelte:head>\s*<title>/);
    expect(src).toMatch(/admin\/dashboard/);
    expect(src).toMatch(/<h1/);
  });
});

describe("announced errors", () => {
  it.each([
    "src/routes/(admin)/admin/articles/ArticleForm.svelte",
    "src/routes/(admin)/admin/pages/PageForm.svelte",
    "src/routes/(admin)/admin/login/+page.svelte",
    "src/routes/(admin)/admin/media/+page.svelte",
  ])("%s marks its error container role=alert", (file) => {
    expect(read(file)).toMatch(/role="alert"/);
  });
  it("media upload never shows the raw response body", () => {
    const media = read("src/routes/(admin)/admin/media/+page.svelte");
    expect(media).not.toMatch(
      /Upload failed \(\$\{res\.status\}\): \$\{text\}/,
    );
    expect(media).toMatch(/checkUpload\(file\)/);
  });
});

describe("storefront", () => {
  it("prose content can't widen the page", () => {
    const css = read("src/app.css");
    expect(css).toMatch(/\.prose \{\s*overflow-wrap: anywhere;/);
    expect(css).toMatch(/\.prose table \{[^}]*overflow-x: auto;/);
  });
  it("facet links don't use aria-pressed", () => {
    expect(read("src/lib/components/shop/FacetSidebar.svelte")).not.toMatch(
      /aria-pressed/,
    );
  });
  it("search landmarks are labelled", () => {
    expect(read("src/lib/components/www/HeaderSearch.svelte")).toMatch(
      /role="search"\s*aria-label=\{m\.search_landmark_site\(\)\}/,
    );
  });
});

describe("editor back links", () => {
  it("pages and forms editors link back with their own label", () => {
    // Pages (admin redesign PR2): the header back arrow, labelled
    // "Pages", replaces the bottom "Back to articles"-style link.
    for (const f of ["pages/new/+page.svelte", "pages/[id]/+page.svelte"]) {
      const src = read(`src/routes/(admin)/admin/${f}`);
      expect(src).toContain("backHref={resolve('/(admin)/admin/pages')}");
      expect(src).toContain("backLabel={m.cms_pages()}");
    }
    // Forms: the same header back arrow (admin kit), labelled "Back to forms".
    for (const f of ["forms/new/+page.svelte", "forms/[id]/+page.svelte"]) {
      const src = read(`src/routes/(admin)/admin/${f}`);
      expect(src).toContain("backHref={resolve('/(admin)/admin/forms')}");
      expect(src).toContain("backLabel={m.cms_back_to_forms()}");
    }
  });
});

describe("messages", () => {
  const en = JSON.parse(read("messages/en.json")) as Record<string, string>;
  const th = JSON.parse(read("messages/th.json")) as Record<string, string>;
  it("en and th have the same keys", () => {
    expect(Object.keys(th).sort()).toEqual(Object.keys(en).sort());
  });
  it.each([
    "skip_to_content",
    "admin_menu_open",
    "admin_error_404_title",
    "cms_back_to_pages",
    "cms_media_error_too_large",
    "cms_role_editor",
  ])("%s is translated to Thai", (key) => {
    expect(th[key]).toBeTruthy();
    expect(th[key]).not.toBe(en[key]);
  });
});
