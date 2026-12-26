/**
 * A saved form's fields come from the database as written, possibly by
 * an older version or the API: a field may lack `required` (or even a
 * label). The kit inputs bind with a fallback (`$bindable(false)` /
 * `$bindable('')`), and Svelte throws props_invalid_value when such a
 * binding receives undefined, which blanked the whole editor page.
 *
 * The editor must therefore bind field properties through a getter that
 * supplies the default without writing it, so an untouched save stores
 * the field list exactly as it was.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const src = readFileSync(
  new URL("./FormEditor.svelte", import.meta.url),
  "utf8",
);

describe("FormEditor field bindings", () => {
  it("never binds a kit input straight to a stored field property", () => {
    expect(src).not.toMatch(/bind:(value|checked)=\{field\.\w+\}/);
  });

  it("reads a missing value as its default without writing it", () => {
    expect(src).toContain("bind:checked={() => field.required ?? false,");
    expect(src).toContain("bind:value={() => field.label ?? '',");
    expect(src).toContain("bind:value={() => field.name ?? '',");
  });
});
