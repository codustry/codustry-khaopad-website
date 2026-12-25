import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * Feedback primitives (P2): navigation progress, reload state, skeletons,
 * Undo toasts. Timing logic is unit-tested in delayed-flag.test.ts; these
 * pin the wiring.
 */
const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8");

describe("navigation progress bar", () => {
  const bar = read("./NavigationProgress.svelte");
  const layout = read("../../../routes/(admin)/admin/+layout.svelte");

  it("is mounted once in the admin shell", () => {
    expect(layout).toContain("<NavigationProgress />");
  });

  it("follows SvelteKit navigation and waits before showing", () => {
    expect(bar).toMatch(/navigating\.to !== null/);
    expect(bar).toMatch(/SHOW_AFTER_MS = 150/);
  });

  it("is an accessible progressbar that never takes pointer events", () => {
    expect(bar).toMatch(/role="progressbar"/);
    expect(bar).toMatch(/aria-label=\{m\.admin_loading_page\(\)\}/);
    expect(bar).toMatch(/pointer-events-none/);
  });

  it("animates with transform only and honours reduced motion", () => {
    expect(bar).toMatch(/scaleX/);
    expect(bar).toMatch(/motion-reduce:transition-none/);
    expect(bar).not.toMatch(/style:width/);
  });
});

describe("IndexTable reload state", () => {
  const table = read("./IndexTable.svelte");

  it("only reacts to slow same-route navigations (> 300 ms)", () => {
    expect(table).toMatch(/RELOAD_FEEDBACK_MS = 300/);
    expect(table).toMatch(
      /navigating\.to\?\.url\.pathname === pageState\.url\.pathname/,
    );
  });

  it("dims the existing rows instead of swapping them (no layout shift)", () => {
    expect(table).toMatch(/aria-busy=\{busy\}/);
    expect(table).toMatch(/busy && 'pointer-events-none opacity-60'/);
  });

  it("shows skeleton rows only for an explicit first load", () => {
    expect(table).toMatch(/rows\.length === 0 && loading/);
  });
});

describe("skeletons", () => {
  it("stop pulsing under reduced motion and stay out of the a11y tree", () => {
    const sk = read("../ui/skeleton/skeleton.svelte");
    expect(sk).toMatch(/motion-reduce:animate-none/);
    expect(sk).toMatch(/aria-hidden="true"/);
  });

  it("announce one loading label for the whole block", () => {
    const rows = read("./SkeletonRows.svelte");
    expect(rows).toMatch(/role="status"/);
    expect(rows).toMatch(/m\.admin_loading\(\)/);
  });
});

describe("Undo toasts", () => {
  const toast = read("./toast.svelte.ts");

  it("offers an Undo action with the translated label", () => {
    expect(toast).toMatch(/undoable:/);
    expect(toast).toMatch(/label: m\.admin_undo\(\)/);
  });

  it("posts to a form action like use:enhance does, then refreshes data", () => {
    expect(toast).toMatch(/"x-sveltekit-action": "true"/);
    expect(toast).toMatch(/deserialize\(/);
    expect(toast).toMatch(/await invalidateAll\(\)/);
  });

  it("is used on the products list instead of a confirm for archive", () => {
    const products = read(
      "../../../routes/(admin)/admin/shop/products/+page.svelte",
    );
    expect(products).toMatch(/toast\.undoable\(/);
    expect(products).toMatch(/submitAction\('\?\/bulk'/);
  });
});
