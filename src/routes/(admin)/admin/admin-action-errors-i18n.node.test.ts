/**
 * QA admin-ux: a Thai admin got English toasts from order, COD,
 * connector, updater and product-sync actions ("Order is not in a
 * fulfillable state …"), because those `fail()` messages were English
 * literals. They go through Paraglide now, so th.json translates them.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const read = (p: string) =>
  readFileSync(new URL(p, import.meta.url).pathname, "utf8");

const en = JSON.parse(read("../../../../messages/en.json")) as Record<
  string,
  string
>;
const th = JSON.parse(read("../../../../messages/th.json")) as Record<
  string,
  string
>;

/** Infrastructure errors nobody acts on; still English, as elsewhere. */
const INFRA = new Set(["Forbidden", "Platform not ready"]);

/** `error: "Sentence"` or `error:\n "Sentence"` / template literals. */
function englishErrors(src: string): string[] {
  return [...src.matchAll(/\berror:\s*(["`])([A-Z][^"`]*)\1/g)]
    .map((m) => m[2])
    .filter((s) => !INFRA.has(s));
}

const FULLY_LOCALISED = [
  "./shop/orders/[id]/+page.server.ts",
  "./settings/apps/[kind]/+page.server.ts",
  "./settings/apps/[kind]/activity/+page.server.ts",
  "./settings/updates/+page.server.ts",
  "./shop/products/import/+page.server.ts",
];

describe("admin action errors are translated", () => {
  it.each(FULLY_LOCALISED)("%s has no English error literals", (file) => {
    expect(englishErrors(read(file))).toEqual([]);
  });

  it("product sync / connector-owned stock errors are messages", () => {
    const src = read("./shop/products/[id]/+page.server.ts");
    for (const s of [
      "Variants of this product are managed in Tonbab",
      "is managed in ${owner.name}",
      "Stock for this SKU is managed by a connected app",
      "Product sync with Tonbab is off.",
    ]) {
      expect(src).not.toContain(s);
    }
  });

  it("every new key is in Thai, not left in English", () => {
    const keys = Object.keys(en).filter((k) =>
      /^(shop_admin_err_|admin_apps_err_|admin_updates_err_|admin_err_super_admin_only$)/.test(
        k,
      ),
    );
    expect(keys.length).toBeGreaterThanOrEqual(29);
    for (const k of keys) {
      expect(th[k], k).toBeTruthy();
      expect(th[k], k).not.toBe(en[k]);
      expect(th[k], k).toMatch(/[฀-๿]/);
      // Same placeholders in both languages.
      const vars = (s: string) =>
        [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      expect(vars(th[k]), k).toEqual(vars(en[k]));
    }
  });
});
