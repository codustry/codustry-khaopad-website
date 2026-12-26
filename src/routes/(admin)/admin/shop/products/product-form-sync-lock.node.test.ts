/**
 * On a Tonbab-synced product the server refuses every variant-structure
 * change with 409 (STRUCTURE_LOCKED_CHANGES in [id]/+page.server.ts), so
 * the editor must not offer them. There is no component test harness in
 * this repo, so this reads the component source: each structure control
 * has to sit behind `variantsLocked` (= locked('variants')).
 */
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const src = readFileSync(
  new URL("./ProductForm.svelte", import.meta.url),
  "utf8",
);
const en = JSON.parse(
  readFileSync(
    new URL("../../../../../../messages/en.json", import.meta.url),
    "utf8",
  ),
);
const th = JSON.parse(
  readFileSync(
    new URL("../../../../../../messages/th.json", import.meta.url),
    "utf8",
  ),
);

/** The source between the last `{#if` that opens before `marker` and the marker. */
function guardOf(marker: string): string {
  const at = src.indexOf(marker);
  expect(at, `marker not found: ${marker}`).toBeGreaterThan(-1);
  const open = src.lastIndexOf("{#if", at);
  return src.slice(open, src.indexOf("}", open) + 1);
}

describe("ProductForm on a synced product", () => {
  it("derives variantsLocked from locked('variants')", () => {
    expect(src).toMatch(
      /const variantsLocked = \$derived\(locked\('variants'\)\)/,
    );
  });

  it.each([
    ["remove value", "structural('removeOptionValue'"],
    ["add value", "addValue(opt.id);"],
    ["add option", "onclick={addOptionAxis}"],
    ["add variant", "<Popover.Root bind:open={addVariantOpen}>"],
  ])("hides %s while variants are locked", (_label, marker) => {
    expect(guardOf(marker)).toContain("!variantsLocked");
  });

  it("does not offer Delete variant while variants are locked", () => {
    expect(src).toMatch(/if \(isAdmin && !variantsLocked &&/);
  });

  it("explains where variants are changed, in both languages", () => {
    expect(src).toContain("m.shop_prod_variants_managed_tonbab()");
    expect(en.shop_prod_variants_managed_tonbab).toMatch(/Tonbab/);
    // Thai copy calls Tonbab by its Thai name, as the rest of th.json does.
    expect(th.shop_prod_variants_managed_tonbab).toMatch(/[฀-๿]/);
  });
});
