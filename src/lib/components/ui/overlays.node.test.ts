import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  ADMIN_SURFACE_SELECTOR,
  OVERLAY_Z,
  overlayPortalTarget,
} from "./portal-target";

/**
 * Overlay primitives (Dialog, AlertDialog, Sheet, Popover, DropdownMenu,
 * Combobox). Keyboard and focus behaviour comes from bits-ui and is
 * exercised in a browser; these tests pin the wiring that makes that
 * behaviour reach the admin: every overlay is a bits-ui primitive, every
 * floating layer portals into the admin surface, layers stack in one
 * order, and close buttons have a name.
 */
const UI = new URL(".", import.meta.url).pathname;
const read = (p: string) => readFileSync(join(UI, p), "utf8");
const OVERLAYS = [
  "dialog",
  "alert-dialog",
  "sheet",
  "popover",
  "dropdown-menu",
  "combobox",
];

function svelteFiles(dir: string): string[] {
  return readdirSync(join(UI, dir))
    .filter((f) => f.endsWith(".svelte"))
    .map((f) => `${dir}/${f}`);
}

describe("overlayPortalTarget", () => {
  it("portals into the admin surface when there is one", () => {
    const surface = { id: "admin" } as unknown as HTMLElement;
    const doc = {
      querySelector: (sel: string) =>
        sel === ADMIN_SURFACE_SELECTOR ? surface : null,
    } as unknown as Pick<Document, "querySelector">;
    expect(overlayPortalTarget(doc)).toBe(surface);
  });

  it("falls back to body outside the admin and during SSR", () => {
    const doc = { querySelector: () => null } as unknown as Pick<
      Document,
      "querySelector"
    >;
    expect(overlayPortalTarget(doc)).toBe("body");
    expect(overlayPortalTarget(undefined)).toBe("body");
  });

  it("stacks floating content above dialogs, and alerts above both", () => {
    const z = (cls: string) => Number(/\d+/.exec(cls)![0]);
    expect(z(OVERLAY_Z.dialog)).toBeLessThan(z(OVERLAY_Z.alertDialog));
    expect(z(OVERLAY_Z.sheet)).toBeLessThan(z(OVERLAY_Z.floating));
    expect(z(OVERLAY_Z.alertDialog)).toBeLessThan(z(OVERLAY_Z.floating));
    // The Toaster (z-80) must stay above every overlay.
    expect(z(OVERLAY_Z.floating)).toBeLessThan(80);
  });
});

describe("overlay primitives", () => {
  for (const dir of OVERLAYS) {
    it(`${dir} is built on bits-ui and exports namespaced parts`, () => {
      const index = read(`${dir}/index.ts`);
      expect(index).toMatch(/from "bits-ui"/);
      expect(index).toMatch(/\bRoot\b/);
      expect(index).toMatch(/\bContent\b/);
    });

    it(`${dir} portals its floating layer into the admin surface`, () => {
      const content = svelteFiles(dir).find((f) =>
        f.endsWith("-content.svelte"),
      );
      expect(content, `${dir} has a *-content.svelte`).toBeTruthy();
      const src = read(content!);
      expect(src).toMatch(/\.Portal to=\{overlayPortalTarget\(\)\}/);
      expect(src).toMatch(/OVERLAY_Z\./);
    });

    it(`${dir} never sets text below the 12px floor`, () => {
      for (const f of svelteFiles(dir)) {
        expect(read(f), f).not.toMatch(/text-\[(?:[0-9]|1[01])px\]/);
      }
    });

    it(`${dir} respects reduced motion where it animates`, () => {
      for (const f of svelteFiles(dir)) {
        const src = read(f);
        if (/starting:/.test(src))
          expect(src, f).toMatch(/motion-reduce:transition-none/);
      }
    });
  }

  it("gives the corner close buttons an accessible name", () => {
    for (const f of [
      "dialog/dialog-content.svelte",
      "sheet/sheet-content.svelte",
    ]) {
      const src = read(f);
      expect(src, f).toMatch(
        /<span class="sr-only">\{m\.admin_close\(\)\}<\/span>/,
      );
      expect(src, f).toMatch(/aria-hidden="true"/);
    }
  });

  it("keeps the sheet a bottom sheet on phones and a side panel from sm up", () => {
    const src = read("sheet/sheet-content.svelte");
    expect(src).toMatch(/defaultVariants: \{ side: 'auto' \}/);
    expect(src).toMatch(/auto: 'inset-x-0 bottom-0[^']*sm:right-0/);
  });

  it("does not let an alert dialog close on an outside click", () => {
    // bits-ui AlertDialog ignores outside clicks by design; the wrapper
    // must not override that with interactOutsideBehavior="close".
    expect(read("alert-dialog/alert-dialog-content.svelte")).not.toMatch(
      /interactOutsideBehavior/,
    );
  });

  it("is not re-exported from the ui barrel (names would collide)", () => {
    // Root / Content / Trigger exist in every overlay: import them as
    // `import * as Dialog from '$lib/components/ui/dialog'`.
    const barrel = read("index.ts");
    for (const dir of OVERLAYS) expect(barrel).not.toContain(`./${dir}"`);
  });
});
