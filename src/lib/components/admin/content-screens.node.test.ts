import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Guards the content-screen primitives (LocaleTabs, MediaField,
 * IndexTable, Modal) and the editors built on them.
 *
 * The risks are behavioural rather than visual: a locale panel that is
 * unmounted instead of hidden silently drops that locale from the save
 * POST; a required field in a hidden panel makes submit fail with no
 * visible reason. Neither breaks a build or a screenshot.
 */
const DIR = new URL(".", import.meta.url).pathname;
const ROUTES = new URL("../../../routes/(admin)/admin/", import.meta.url)
  .pathname;
const read = (name: string) => readFileSync(join(DIR, name), "utf8");
const route = (p: string) => readFileSync(join(ROUTES, p), "utf8");
/** Markup only: drop <script> blocks and HTML comments. */
const markup = (src: string) =>
  src.replace(/<script[\s\S]*?<\/script>/g, "").replace(/<!--[\s\S]*?-->/g, "");

describe("LocaleTabs", () => {
  const src = read("LocaleTabs.svelte");

  it("hides inactive panels instead of unmounting them", () => {
    // Both locales post in one form and both are in the dirty snapshot.
    expect(src).toMatch(/hidden=\{active !== loc\.code\}/);
    expect(markup(src)).not.toMatch(/\{#if active ===/);
  });

  it("reveals a hidden panel when one of its fields is invalid", () => {
    // `invalid` does not bubble; capture it and un-hide synchronously,
    // before the browser tries to focus the field.
    expect(src).toContain("oninvalidcapture");
    expect(src).toMatch(/panelEl\.hidden = false/);
  });

  it("is a real tab list for assistive tech", () => {
    expect(src).toContain('role="tablist"');
    expect(src).toContain('role="tab"');
    expect(src).toContain('role="tabpanel"');
    expect(src).toContain("aria-selected");
    expect(src).toContain("aria-controls");
    // Arrow keys move between tabs (roving tabindex).
    expect(src).toContain("ArrowRight");
    expect(src).toMatch(/tabindex=\{selected \? 0 : -1\}/);
  });
});

describe("MediaField", () => {
  const src = read("MediaField.svelte");

  it("picks from the library rather than asking for a pasted id", () => {
    expect(src).toContain("MediaPicker");
    // The id input is still there (it is what posts) but inside a
    // collapsed disclosure, not the primary control.
    expect(markup(src)).toMatch(/<details[\s\S]*\{name\}[\s\S]*<\/details>/);
  });
});

describe("IndexTable", () => {
  const src = read("IndexTable.svelte");

  it("drives views from the URL and resets paging on a view change", () => {
    expect(src).toContain("viewParam");
    expect(src).toMatch(/next\.delete\('page'\)/);
    expect(src).toContain("aria-current");
  });

  it("tells a filtered empty view apart from no records at all", () => {
    expect(src).toContain("admin_no_results");
    expect(src).toContain("admin_clear_filters");
  });

  it("renders a stacked list on phones instead of a sideways table", () => {
    expect(src).toMatch(/hidden border-t border-border sm:block/);
    expect(src).toMatch(/<ul[^>]*sm:hidden/);
  });

  it("shows the range and keeps other query params when paging", () => {
    expect(src).toContain("admin_index_range");
    expect(src).toContain("pageHref(");
  });
});

describe("Modal", () => {
  const src = read("Modal.svelte");

  it("delegates focus trap, Escape and ARIA to the bits-ui Dialog primitive", () => {
    // The hand-rolled focusTrap version is gone; one tested primitive
    // owns modal mechanics for every dialog in the admin.
    expect(src).toContain("$lib/components/ui/dialog");
    expect(src).toContain("<Dialog.Root");
    expect(src).toContain("<Dialog.Title>");
    expect(src).not.toContain("use:focusTrap");
  });
});

describe("article and page editors", () => {
  for (const [name, file] of [
    ["ArticleForm", "articles/ArticleForm.svelte"],
    ["PageForm", "pages/PageForm.svelte"],
  ] as const) {
    const src = route(file);

    it(`${name} keeps both locales' inputs in the form`, () => {
      for (const field of ["title_en", "body_en", "title_th", "body_th"]) {
        expect(src).toContain(`name="${field}"`);
      }
      expect(src).toContain("<LocaleTabs");
    });

    it(`${name} guards unsaved changes and has a sticky save`, () => {
      expect(src).toContain("guardUnsavedChanges");
      expect(src).toContain("<SaveBar");
    });
  }

  it("the article cover is a MediaField posting cover_media_id", () => {
    const src = route("articles/ArticleForm.svelte");
    expect(src).toMatch(/<MediaField[\s\S]*?name="cover_media_id"/);
  });
});

describe("index screens", () => {
  for (const file of ["articles/+page.svelte", "pages/+page.svelte"]) {
    it(`${file} uses IndexTable with a row menu, not per-row red buttons`, () => {
      const src = route(file);
      expect(src).toContain("<IndexTable");
      expect(src).toContain("<ActionMenu");
      expect(markup(src)).not.toMatch(/variant="ghost"[^>]*text-destructive/);
    });
  }

  it("categories and tags share the taxonomy screen", () => {
    expect(route("categories/+page.svelte")).toContain("<TaxonomyIndex");
    expect(route("tags/+page.svelte")).toContain("<TaxonomyIndex");
    const tax = read("TaxonomyIndex.svelte");
    expect(tax).toContain("<IndexTable");
    expect(tax).toContain("<Modal");
    expect(tax).toContain("<LocaleTabs");
  });
});

describe("IndexTable v2", () => {
  const src = read("IndexTable.svelte");
  const chips = read("FilterChips.svelte");
  const toolbar = read("TableToolbar.svelte");

  it("renders filters as chips with popovers, and a sheet on phones", () => {
    expect(toolbar).toContain("<FilterChips");
    expect(chips).toContain("<Popover.Root");
    expect(chips).toContain("<Sheet.Root");
    // Native radios: arrow keys and group semantics for free.
    expect(chips).toMatch(/type="radio"/);
    expect(chips).toContain("admin_filter_clear_named");
  });

  it("matches saved views by normalised query and undoes a delete", () => {
    expect(src).toContain("normaliseViewQuery(params)");
    expect(src).toContain("/api/admin/saved-views");
    expect(src).toMatch(/toast\.undoable\(m\.admin_view_deleted\(\)/);
  });

  it("offers sort and bulk selection on phones, where headers are hidden", () => {
    expect(src).toContain("m.admin_sort_by()");
    expect(src).toMatch(
      /selectMode \? m\.admin_done\(\) : m\.admin_select\(\)/,
    );
  });

  it("focuses the list search on /", () => {
    expect(toolbar).toMatch(/event\.key !== '\/'/);
  });
});
