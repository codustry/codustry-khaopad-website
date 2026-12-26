import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

/**
 * #160 C3/C6/C8 — structural pins for the shop admin editor work.
 *
 * These read source files rather than rendering components: the
 * regressions they guard (dropping the SaveBar wiring, losing the FTS
 * refresh, re-introducing hardcoded English) are all visible in the
 * source, and rendering Svelte 5 components needs a browser-ish
 * environment this test suite deliberately does not have.
 */

const here = (rel: string) =>
  new URL(rel, import.meta.url).pathname
    .replace(/%5B/g, "[")
    .replace(/%5D/g, "]");

const read = (rel: string) => readFileSync(here(rel), "utf8");

describe("product editor (C3)", () => {
  // The edit and new pages both render the shared ProductForm.
  const page = read("./products/ProductForm.svelte");
  const server = read("./products/[id]/+page.server.ts");

  it("wires SaveBar + DirtyState + guardUnsavedChanges", () => {
    expect(page).toMatch(/SaveBar/);
    expect(page).toMatch(/new DirtyState\(/);
    expect(page).toMatch(/guardUnsavedChanges\(/);
    expect(page).toMatch(/dirty\.beginSave\(\)/);
    expect(page).toMatch(/dirty\.commit\(/);
  });

  it("edits both locales, vendor/productType, and per-variant price/compare-at/SKU", () => {
    for (const name of [
      'name="title_en"',
      'name="title_th"',
      'name="description_en"',
      'name="description_th"',
      'name="vendor"',
      'name="product_type"',
    ]) {
      expect(page).toContain(name);
    }
    // Rows post as `${prefix}_price` etc., prefix = variant_<id>.
    expect(page).toMatch(/prefix: `variant_\$\{v\.id\}`/);
    for (const suffix of [
      "price",
      "compare_at",
      "sku",
      "barcode",
      "media",
      "adjust",
    ]) {
      expect(page).toContain(`name={\`\${row.prefix}_${suffix}\`}`);
    }
    // One form: the per-row inventory forms are gone, so the status and
    // stock controls live inside the save form.
    expect(page).not.toMatch(/action="\?\/adjustInventory"/);
    expect(page).not.toMatch(/action="\?\/setStatus"/);
  });

  it("the save action goes through the service write paths + audit log", () => {
    expect(server).toMatch(/save:\s*async/);
    expect(server).toMatch(/svc\.updateProduct\(/);
    expect(server).toMatch(/svc\.upsertLocalization\(/);
    expect(server).toMatch(/svc\.updateVariant\(/);
    expect(server).toMatch(/logAudit\([^)]*"product\.updated"/);
  });
});

describe("service write paths refresh the search index (A3 hazard)", () => {
  const service = readFileSync(
    new URL("../../../../plugins/shop/service.ts", import.meta.url).pathname,
    "utf8",
  );

  it("upsertLocalization calls refreshProductIndex after the localization write", () => {
    const start = service.indexOf("async upsertLocalization");
    expect(start).toBeGreaterThan(-1);
    const end = service.indexOf("async updateVariant", start);
    const method = service.slice(start, end);
    // Without this, an edited title keeps serving the STALE index entry.
    expect(method).toMatch(/refreshProductIndex\(this\.db, productId\)/);
    // And NOT swallowed best-effort like createProduct: the admin form
    // action must be able to surface the failure.
    expect(method).not.toMatch(/refreshProductIndex\([^)]*\)\.catch/);
  });
});

describe("global ⌘S (C8)", () => {
  const layout = readFileSync(
    new URL("../+layout.svelte", import.meta.url).pathname,
    "utf8",
  );
  const saveBar = readFileSync(
    new URL("../../../../lib/components/admin/SaveBar.svelte", import.meta.url)
      .pathname,
    "utf8",
  );

  it("the admin layout listens for meta/ctrl+S and preventDefaults", () => {
    expect(layout).toMatch(/svelte:window onkeydown=\{onGlobalKeydown\}/);
    expect(layout).toMatch(/metaKey \|\| event\.ctrlKey/);
    expect(layout).toMatch(/event\.preventDefault\(\)/);
    expect(layout).toMatch(/\[data-savebar-submit\]/);
  });

  it("SaveBar's primary button carries the data-savebar-submit hook", () => {
    expect(saveBar).toMatch(/data-savebar-submit/);
  });

  it("the settings page uses SaveBar + dirty guard", () => {
    const settings = readFileSync(
      new URL("../settings/+page.svelte", import.meta.url).pathname,
      "utf8",
    );
    expect(settings).toMatch(/<SaveBar /);
    expect(settings).toMatch(/guardUnsavedChanges\(/);
    // FormData-based snapshot: fields added later are tracked without
    // editing a hand-maintained list.
    expect(settings).toMatch(/new FormData\(formEl\)/);
  });
});

describe("shop admin pages speak Paraglide, not hardcoded English (C6)", () => {
  // Spot-pins: known strings that used to be hardcoded must now be gone.
  // (orders/[id] is excluded — owned by another Phase C agent.)
  const cases: Array<[string, string[]]> = [
    [
      "./products/+page.svelte",
      ["Create your first product", "No products yet.", ">New product<"],
    ],
    [
      "./products/new/+page.svelte",
      ["English (required)", "Pricing + inventory", "Create product</"],
    ],
    [
      "./products/[id]/+page.svelte",
      ["Danger zone", "Adjust inventory", "Delete this product"],
    ],
    [
      "./collections/+page.svelte",
      [
        "Group products for storefront browsing.",
        "New collection<",
        "(untitled)",
      ],
    ],
    [
      "./orders/+page.svelte",
      ["No orders yet.", 'header: "Placed"', "header: 'Placed'"],
    ],
    [
      "./discounts/+page.svelte",
      ['title="Discount codes"', "Percent off<", "No codes yet.<"],
    ],
  ];

  for (const [file, banned] of cases) {
    it(`${file} contains none of its former hardcoded strings`, () => {
      const src = read(file);
      expect(src).toMatch(/\$lib\/paraglide\/messages/);
      for (const text of banned) {
        expect(src).not.toContain(text);
      }
    });
  }
});

describe("product screens (M2b source pins)", () => {
  const form = read("./products/ProductForm.svelte");
  const create = read("./products/new/+page.server.ts");
  const list = read("./products/+page.svelte");
  const editServer = read("./products/[id]/+page.server.ts");

  it("creates a product with its options and variants in one submit", () => {
    expect(create).toMatch(/parseOptions\(fd\)/);
    expect(create).toMatch(/parseNewVariants\(fd, options\)/);
    expect(create).toMatch(/options: optionInputs/);
    expect(create).toMatch(/initialOnHand: row\.initialOnHand/);
    // A taken SKU is caught before createProduct writes the product row.
    expect(create.indexOf("already used by another variant")).toBeLessThan(
      create.indexOf("svc.createProduct("),
    );
  });

  it("keeps status and stock inside the one form", () => {
    expect(form).toMatch(/<Select name="status"/);
    expect(form).toMatch(/<SaveBar/);
    expect(form).toMatch(/Popover\.Root/);
    // Stock edits are ledger adjustments applied on save, with notify.
    expect(editServer).toMatch(
      /svc\.adjustInventory\(variantId, Math\.trunc\(delta\)\)/,
    );
    expect(editServer).toMatch(/for \(const a of adjustments\)/);
  });

  it("shows media: an ordered gallery (first = featured) and per-variant images", () => {
    expect(form).toMatch(/name="gallery_media_id"/);
    expect(form).toMatch(
      /name="featured_media_id" value=\{images\[0\]\?\.mediaId \?\? ''\}/,
    );
    // Several images at once from the library.
    expect(form).toMatch(/<MediaPicker[\s\S]*multiple[\s\S]*onSelectMany=/);
    // Reorder works without a mouse: labelled move buttons and a live
    // announcement, alongside drag and drop.
    expect(form).toContain("m.shop_prod_gallery_move_earlier(");
    expect(form).toContain("m.shop_prod_gallery_move_later(");
    expect(form).toMatch(/aria-live="polite">\{galleryStatus\}/);
    expect(form).toMatch(/draggable="true"/);
    expect(editServer).toMatch(/svc\.setProductMedia\(params\.id, gallery\)/);
  });

  it("edits variant structure through dedicated actions, never mid-edit", () => {
    for (const action of [
      "addOption",
      "addOptionValue",
      "removeOptionValue",
      "addVariant",
      "archiveVariant",
      "restoreVariant",
      "deleteVariant",
    ]) {
      expect(editServer, action).toMatch(new RegExp(`\\b${action}: async`));
    }
    expect(form).toMatch(
      /if \(dirty\.dirty\) \{\s*toast\.error\(m\.shop_prod_structure_save_first/,
    );
  });

  it("has cost (with margin), weight and the overselling switch", () => {
    expect(form).toMatch(/name=\{`\$\{row\.prefix\}_cost`\}/);
    expect(form).toMatch(/_weight_unit`/);
    expect(form).toMatch(/_continue_selling_present`/);
    expect(form).toContain("marginOf(");
  });

  it("lists products with thumbnails, phone cards and one row menu", () => {
    expect(list).toMatch(/thumbnail=\{thumb\}/);
    expect(list).toMatch(/mobileRow=\{mobileCard\}/);
    expect(list).toMatch(/<ActionMenu/);
    expect(list).not.toMatch(/<code/);
    expect(list).toMatch(/param: 'lang'/);
  });
});
