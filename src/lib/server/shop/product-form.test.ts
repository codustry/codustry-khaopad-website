import { describe, expect, it } from "vitest";
import {
  existingVariantIds,
  parseGallery,
  parseIdList,
  parseNewVariants,
  parseOptions,
  parseStockInt,
  parseTags,
  parseVariantExtras,
  parseVariantFields,
} from "./product-form";

function form(entries: Array<[string, string]>): FormData {
  const fd = new FormData();
  for (const [k, v] of entries) fd.append(k, v);
  return fd;
}

describe("parseTags / parseIdList", () => {
  it("trims and de-duplicates tags case-insensitively", () => {
    const fd = form([
      ["tags", " Cotton "],
      ["tags", "cotton"],
      ["tags", ""],
      ["tags", "Gift"],
    ]);
    expect(parseTags(fd)).toEqual(["Cotton", "Gift"]);
  });

  it("keeps only id-shaped values", () => {
    const fd = form([
      ["collection_ids", "seed_col_home"],
      ["collection_ids", "bad id;"],
      ["collection_ids", "seed_col_home"],
    ]);
    expect(parseIdList(fd, "collection_ids")).toEqual(["seed_col_home"]);
  });
});

describe("parseOptions", () => {
  it("parses parallel name/value fields and skips blank rows", () => {
    const fd = form([
      ["option_name", "Colour"],
      ["option_values", "Natural, Indigo"],
      ["option_name", ""],
      ["option_values", ""],
    ]);
    expect(parseOptions(fd)).toEqual([
      { name: "Colour", values: ["Natural", "Indigo"] },
    ]);
  });

  it("rejects a nameless option, a duplicate name and an empty value list", () => {
    expect(
      parseOptions(
        form([
          ["option_name", ""],
          ["option_values", "S"],
        ]),
      ),
    ).toMatchObject({ field: "option_name" });
    expect(
      parseOptions(
        form([
          ["option_name", "Size"],
          ["option_values", "S"],
          ["option_name", "size"],
          ["option_values", "M"],
        ]),
      ),
    ).toMatchObject({ field: "option_name" });
    expect(
      parseOptions(
        form([
          ["option_name", "Size"],
          ["option_values", " , "],
        ]),
      ),
    ).toMatchObject({ field: "option_values" });
  });

  it("caps options at three and variants at 100", () => {
    const four: Array<[string, string]> = [];
    for (const n of ["A", "B", "C", "D"]) {
      four.push(["option_name", n], ["option_values", "x"]);
    }
    expect(parseOptions(form(four))).toMatchObject({ field: "option_name" });
    const many = Array.from({ length: 11 }, (_, i) => `v${i}`).join(",");
    expect(
      parseOptions(
        form([
          ["option_name", "A"],
          ["option_values", many],
          ["option_name", "B"],
          ["option_values", many],
        ]),
      ),
    ).toMatchObject({ field: "option_values" });
  });
});

describe("parseVariantFields", () => {
  it("converts baht to satang and blanks to null", () => {
    const fd = form([
      ["v_price", "199.50"],
      ["v_compare_at", ""],
      ["v_sku", " TEE-S "],
      ["v_barcode", ""],
      ["v_media", "seed_media_x"],
    ]);
    expect(parseVariantFields(fd, "v")).toEqual({
      priceSatang: 19950,
      compareAtSatang: null,
      sku: "TEE-S",
      barcode: null,
      mediaId: "seed_media_x",
    });
  });

  it("rejects a missing price or a bad compare-at", () => {
    expect(parseVariantFields(form([["v_price", ""]]), "v")).toMatchObject({
      field: "v_price",
    });
    expect(
      parseVariantFields(
        form([
          ["v_price", "10"],
          ["v_compare_at", "abc"],
        ]),
        "v",
      ),
    ).toMatchObject({ field: "v_compare_at" });
  });
});

describe("parseStockInt", () => {
  it("accepts whole numbers within bounds", () => {
    expect(parseStockInt("", 0)).toBe(0);
    expect(parseStockInt("12", 0)).toBe(12);
    expect(parseStockInt("-3", -1_000_000)).toBe(-3);
  });
  it("rejects decimals, negatives below min and huge values", () => {
    expect(parseStockInt("1.5", 0)).toBeNull();
    expect(parseStockInt("-1", 0)).toBeNull();
    expect(parseStockInt("2000000", 0)).toBeNull();
  });
});

describe("parseNewVariants", () => {
  const options = [{ name: "Colour", values: ["Natural", "Indigo"] }];
  const row = (key: string, extra: Array<[string, string]> = []) => [
    ["variant_key", key] as [string, string],
    [`variant_${key}_price`, "450"] as [string, string],
    ...extra,
  ];

  it("maps every combination with its initial stock", () => {
    const fd = form([
      ...row("0", [
        ["variant_0_stock", "4"],
        ["variant_0_sku", "A"],
      ]),
      ...row("1", [["variant_1_sku", "B"]]),
    ]);
    const rows = parseNewVariants(fd, options);
    expect(Array.isArray(rows)).toBe(true);
    if (!Array.isArray(rows)) return;
    expect(rows.map((r) => [r.combo, r.initialOnHand, r.sku])).toEqual([
      [[0], 4, "A"],
      [[1], 0, "B"],
    ]);
  });

  it("uses the 'default' row when there are no options", () => {
    const rows = parseNewVariants(form(row("default")), []);
    expect(Array.isArray(rows) && rows[0].combo).toEqual([]);
  });

  it("rejects a missing combination, a duplicate key or an out-of-range index", () => {
    expect(parseNewVariants(form(row("0")), options)).toMatchObject({
      field: "variant_key",
    });
    expect(
      parseNewVariants(form([...row("0"), ...row("0")]), options),
    ).toMatchObject({ field: "variant_key" });
    expect(
      parseNewVariants(form([...row("0"), ...row("2")]), options),
    ).toMatchObject({ field: "variant_key" });
  });

  it("rejects a duplicate SKU and negative stock", () => {
    expect(
      parseNewVariants(
        form([
          ...row("0", [["variant_0_sku", "X"]]),
          ...row("1", [["variant_1_sku", "X"]]),
        ]),
        options,
      ),
    ).toMatchObject({ field: "sku" });
    expect(
      parseNewVariants(
        form([...row("0", [["variant_0_stock", "-1"]]), ...row("1")]),
        options,
      ),
    ).toMatchObject({ field: "variant_0_stock" });
  });
});

describe("existingVariantIds", () => {
  it("collects ids from the price keys", () => {
    const fd = form([
      ["variant_abc_price", "1"],
      ["variant_abc_sku", ""],
      ["variant_x_y_price", "2"],
    ]);
    expect(existingVariantIds(fd)).toEqual(["abc", "x_y"]);
  });
});

describe("parseVariantExtras", () => {
  it("parses cost, weight with its unit and the overselling switch", () => {
    const fd = form([
      ["v_cost", "80.50"],
      ["v_weight", "1.2"],
      ["v_weight_unit", "kg"],
      ["v_continue_selling_present", "1"],
      ["v_continue_selling", "on"],
    ]);
    expect(parseVariantExtras(fd, "v")).toEqual({
      costSatang: 8050,
      weightGrams: 1200,
      continueSelling: true,
    });
  });

  it("only returns the keys that were posted, and clears blanks", () => {
    expect(parseVariantExtras(form([]), "v")).toEqual({});
    expect(
      parseVariantExtras(
        form([
          ["v_cost", ""],
          ["v_weight", ""],
          ["v_continue_selling_present", "1"],
        ]),
        "v",
      ),
    ).toEqual({ costSatang: null, weightGrams: null, continueSelling: false });
  });

  it("accepts a zero cost and rejects junk", () => {
    expect(parseVariantExtras(form([["v_cost", "0"]]), "v")).toEqual({
      costSatang: 0,
    });
    expect(parseVariantExtras(form([["v_cost", "-5"]]), "v")).toMatchObject({
      field: "v_cost",
    });
    expect(
      parseVariantExtras(form([["v_weight", "heavy"]]), "v"),
    ).toMatchObject({ field: "v_weight" });
  });
});

describe("parseGallery", () => {
  it("is null when the form has no gallery", () => {
    expect(parseGallery(form([["gallery_media_id", "m1"]]))).toBeNull();
  });

  it("keeps order, pairs alt text, drops junk and duplicates", () => {
    const fd = form([
      ["gallery_present", "1"],
      ["gallery_media_id", "m2"],
      ["gallery_alt", "  Back   view "],
      ["gallery_media_id", "bad id!"],
      ["gallery_alt", "x"],
      ["gallery_media_id", "m1"],
      ["gallery_alt", ""],
      ["gallery_media_id", "m2"],
      ["gallery_alt", "dupe"],
    ]);
    expect(parseGallery(fd)).toEqual([
      { mediaId: "m2", alt: "Back view" },
      { mediaId: "m1", alt: null },
    ]);
  });

  it("an empty gallery is an empty list (clears it)", () => {
    expect(parseGallery(form([["gallery_present", "1"]]))).toEqual([]);
  });
});
