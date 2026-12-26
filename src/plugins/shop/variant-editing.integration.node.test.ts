import Database from "better-sqlite3";
import { readFileSync, readdirSync } from "node:fs";
import { beforeEach, describe, expect, it } from "vitest";
import { ShopService, ShopValidationError } from "./service";

/**
 * Editing the variant structure of an existing product against REAL
 * SQLite with the real migrations (same d1Shim harness as
 * product-editor.integration.node.test.ts): unique combinations,
 * archive-not-delete for anything an order points at, and the
 * at-least-one-active-variant rule.
 */
const MIGRATIONS_DIR = new URL("../../../drizzle", import.meta.url).pathname;

/** Minimal D1Database shim over better-sqlite3, enough for Drizzle's d1 driver. */
function d1Shim(db: Database.Database): D1Database {
  const run = (sql: string, params: unknown[]) => {
    const numbered = [...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]));
    const bound =
      numbered.length > 0 ? numbered.map((n) => params[n - 1]) : params;
    const stmt = db.prepare(sql.replace(/\?\d+/g, "?"));
    if (/^\s*(select|pragma)/i.test(sql) || /returning/i.test(sql)) {
      const results = stmt.all(...bound);
      return { results, success: true, meta: {} };
    }
    const info = stmt.run(...bound);
    return { results: [], success: true, meta: { changes: info.changes } };
  };
  const makeStmt = (sql: string, params: unknown[] = []): D1PreparedStatement =>
    ({
      bind: (...p: unknown[]) => makeStmt(sql, p),
      all: async () => run(sql, params),
      run: async () => run(sql, params),
      first: async (col?: string) => {
        const r = run(sql, params).results as Record<string, unknown>[];
        const row = r[0] ?? null;
        return col && row ? row[col] : row;
      },
      raw: async () =>
        (run(sql, params).results as Record<string, unknown>[]).map((r) =>
          Object.values(r),
        ),
    }) as unknown as D1PreparedStatement;

  return {
    prepare: (sql: string) => makeStmt(sql),
    batch: async (stmts: D1PreparedStatement[]) =>
      Promise.all(stmts.map((s) => s.run())),
    exec: async (sql: string) => {
      db.exec(sql);
      return { count: 0, duration: 0 };
    },
    dump: async () => new ArrayBuffer(0),
  } as unknown as D1Database;
}

function migrated(): Database.Database {
  const db = new Database(":memory:");
  for (const file of readdirSync(MIGRATIONS_DIR)
    .filter((f) => f.endsWith(".sql"))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS_DIR}/${file}`, "utf8");
    for (const stmt of sql.split("--> statement-breakpoint")) {
      if (stmt.trim()) db.exec(stmt);
    }
  }
  return db;
}

let sqlite: Database.Database;
let svc: ShopService;
let productId: string;
let sizeId: string;
let colourId: string;
const ids: Record<string, string> = {};

beforeEach(async () => {
  sqlite = migrated();
  svc = new ShopService(d1Shim(sqlite));
  productId = await svc.createProduct({
    status: "active",
    localizations: { en: { title: "Canvas Tote" } },
    options: [
      {
        id: "opt_size",
        name: "Size",
        position: 1,
        values: [
          { id: "val_s", value: "S" },
          { id: "val_m", value: "M" },
        ],
      },
      {
        id: "opt_colour",
        name: "Colour",
        position: 2,
        values: [{ id: "val_natural", value: "Natural" }],
      },
    ],
    variants: [
      {
        sku: "TOTE-S",
        priceSatang: 50000,
        optionValueIds: ["val_s", "val_natural"],
      },
      {
        sku: "TOTE-M",
        priceSatang: 55000,
        optionValueIds: ["val_m", "val_natural"],
      },
    ],
  });
  sizeId = "opt_size";
  colourId = "opt_colour";
  const p = await svc.getProduct(productId);
  for (const v of p!.variants) ids[v.sku!] = v.id;
});

async function variants() {
  return (await svc.getProduct(productId))!.variants.map((v) => ({
    title: v.titleCached,
    status: v.status,
  }));
}

describe("addOptionValue / addVariant", () => {
  it("adds a value, then a variant for the new combination with stock", async () => {
    const { id: valL } = await svc.addOptionValue(productId, sizeId, "L");
    const variantId = await svc.addVariant(productId, {
      optionValueIds: [valL, "val_natural"],
      priceSatang: 60000,
      sku: "TOTE-L",
      initialOnHand: 7,
      costSatang: 21000,
    });
    const p = await svc.getProduct(productId);
    const added = p!.variants.find((v) => v.id === variantId)!;
    expect(added.titleCached).toBe("L / Natural");
    expect(added.position).toBe(3);
    // Read directly: the d1Shim's raw() flattens joined rows by column
    // name, so getProduct()'s inventory join is not reliable under it.
    expect(
      sqlite
        .prepare(
          `SELECT l.on_hand, l.reserved, l.location_id FROM shop_inventory_levels l
           JOIN shop_inventory_items i ON i.id = l.item_id WHERE i.variant_id = ?`,
        )
        .all(variantId),
    ).toEqual([{ on_hand: 7, reserved: 0, location_id: "default" }]);
    expect(p!.options[0].values.map((v) => v.value)).toEqual(["S", "M", "L"]);
    const settings = await svc.getInventorySettings([variantId]);
    expect(settings.get(variantId)?.costSatang).toBe(21000);
  });

  it("refuses a duplicate value, case-insensitively", async () => {
    await expect(svc.addOptionValue(productId, sizeId, " m ")).rejects.toThrow(
      /already a value/,
    );
  });

  it("refuses a combination that already exists", async () => {
    await expect(
      svc.addVariant(productId, {
        optionValueIds: ["val_natural", "val_s"],
        priceSatang: 1000,
      }),
    ).rejects.toThrow(/already exists/);
  });

  it("points at restoring when an archived variant has the combination", async () => {
    await svc.archiveVariant(productId, ids["TOTE-S"]);
    await expect(
      svc.addVariant(productId, {
        optionValueIds: ["val_s", "val_natural"],
        priceSatang: 1000,
      }),
    ).rejects.toThrow(/Restore it instead/);
  });

  it("needs exactly one value per option, from this product", async () => {
    const { id: valL } = await svc.addOptionValue(productId, sizeId, "L");
    await expect(
      svc.addVariant(productId, { optionValueIds: [valL], priceSatang: 1000 }),
    ).rejects.toThrow(/Pick a value for Colour/);
    await expect(
      svc.addVariant(productId, {
        optionValueIds: [valL, "val_m", "val_natural"],
        priceSatang: 1000,
      }),
    ).rejects.toThrow(/one value for each option/);
    await expect(
      svc.addVariant(productId, {
        optionValueIds: [valL, "someone-elses"],
        priceSatang: 1000,
      }),
    ).rejects.toBeInstanceOf(ShopValidationError);
  });

  it("refuses a taken SKU and a non-positive price without writing", async () => {
    const { id: valL } = await svc.addOptionValue(productId, sizeId, "L");
    await expect(
      svc.addVariant(productId, {
        optionValueIds: [valL, "val_natural"],
        priceSatang: 1000,
        sku: "TOTE-S",
      }),
    ).rejects.toThrow(/already used/);
    await expect(
      svc.addVariant(productId, {
        optionValueIds: [valL, "val_natural"],
        priceSatang: 0,
      }),
    ).rejects.toThrow(/positive/);
    expect(await variants()).toHaveLength(2);
  });
});

describe("addOption", () => {
  it("adds an axis and gives every variant its first value", async () => {
    await svc.addOption(productId, "Strap", "Short");
    expect((await variants()).map((v) => v.title)).toEqual([
      "S / Natural / Short",
      "M / Natural / Short",
    ]);
  });

  it("turns a single-variant product into one with options", async () => {
    const plain = await svc.createProduct({
      localizations: { en: { title: "Mug" } },
      variants: [{ priceSatang: 30000, optionValueIds: [] }],
    });
    await expect(
      svc.addVariant(plain, { optionValueIds: [], priceSatang: 1000 }),
    ).rejects.toThrow(/Add an option/);
    const { optionId, valueId } = await svc.addOption(plain, "Colour", "White");
    const { id: black } = await svc.addOptionValue(plain, optionId, "Black");
    await svc.addVariant(plain, {
      optionValueIds: [black],
      priceSatang: 32000,
    });
    const p = await svc.getProduct(plain);
    expect(p!.variants.map((v) => v.titleCached)).toEqual(["White", "Black"]);
    expect(p!.variants[0].optionValueIds).toEqual([valueId]);
  });

  it("refuses a fourth option and a duplicate name", async () => {
    await expect(svc.addOption(productId, "size", "x")).rejects.toThrow(
      /already has an option/,
    );
    await svc.addOption(productId, "Strap", "Short");
    await expect(svc.addOption(productId, "Lining", "None")).rejects.toThrow(
      /at most 3/,
    );
  });
});

describe("archive / restore / delete", () => {
  function seedOrderFor(variantId: string) {
    sqlite.exec(`INSERT INTO shop_orders (id, order_number, email, status, subtotal_satang, total_satang, created_at, updated_at)
      VALUES ('o1', 'KHP-2026-00001', 'a@example.com', 'paid', 50000, 50000, 'now', 'now')`);
    sqlite
      .prepare(
        `INSERT INTO shop_order_items (id, order_id, variant_id, quantity, title_snapshot, price_snapshot_satang, line_subtotal_satang)
         VALUES ('oi1', 'o1', ?, 1, 'Canvas Tote', 50000, 50000)`,
      )
      .run(variantId);
  }

  it("archives and restores a variant", async () => {
    await svc.archiveVariant(productId, ids["TOTE-M"]);
    expect((await variants())[1].status).toBe("archived");
    await svc.restoreVariant(productId, ids["TOTE-M"]);
    expect((await variants())[1].status).toBe("active");
  });

  it("never archives or deletes the last active variant", async () => {
    await svc.archiveVariant(productId, ids["TOTE-M"]);
    await expect(svc.archiveVariant(productId, ids["TOTE-S"])).rejects.toThrow(
      /at least one active variant/,
    );
    await expect(svc.deleteVariant(productId, ids["TOTE-S"])).rejects.toThrow(
      /at least one active variant/,
    );
  });

  it("refuses to delete a variant that is on an order — archive instead", async () => {
    seedOrderFor(ids["TOTE-M"]);
    const usage = await svc.variantUsage([ids["TOTE-M"], ids["TOTE-S"]]);
    expect(usage.get(ids["TOTE-M"])).toEqual({
      orders: 1,
      carts: 0,
      bundles: 0,
    });
    expect(usage.get(ids["TOTE-S"])).toEqual({
      orders: 0,
      carts: 0,
      bundles: 0,
    });
    await expect(svc.deleteVariant(productId, ids["TOTE-M"])).rejects.toThrow(
      /Archive it instead/,
    );
    await svc.archiveVariant(productId, ids["TOTE-M"]);
    expect((await variants())[1].status).toBe("archived");
  });

  it("deletes an unreferenced variant with its stock and option rows", async () => {
    const id = ids["TOTE-M"];
    await svc.deleteVariant(productId, id);
    expect(await variants()).toEqual([
      { title: "S / Natural", status: "active" },
    ]);
    for (const table of [
      "shop_inventory_items",
      "shop_product_variant_options",
    ]) {
      const n = sqlite
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE variant_id = ?`)
        .get(id) as { n: number };
      expect(n.n, table).toBe(0);
    }
  });

  it("rejects variants of another product", async () => {
    const other = await svc.createProduct({
      localizations: { en: { title: "Other" } },
      variants: [{ priceSatang: 100, optionValueIds: [] }],
    });
    await expect(svc.archiveVariant(other, ids["TOTE-S"])).rejects.toThrow(
      /Unknown variant/,
    );
  });
});

describe("removeOptionValue", () => {
  it("removes an unused value but not one a variant uses", async () => {
    const { id } = await svc.addOptionValue(productId, sizeId, "XL");
    await svc.removeOptionValue(productId, id);
    await expect(svc.removeOptionValue(productId, "val_s")).rejects.toThrow(
      /used by 1 variant/,
    );
  });

  it("keeps the last value of an option", async () => {
    // An option whose only value no variant uses: possible once its
    // variants are gone, simulated here by unlinking them directly.
    sqlite
      .prepare(
        `DELETE FROM shop_product_variant_options WHERE option_value_id = ?`,
      )
      .run("val_natural");
    await expect(
      svc.removeOptionValue(productId, "val_natural"),
    ).rejects.toThrow(/at least one value/);
    expect(colourId).toBe("opt_colour");
  });
});

describe("cost, weight and overselling", () => {
  it("writes only the keys present and reads them back", async () => {
    const id = ids["TOTE-S"];
    await svc.updateInventorySettings(id, { costSatang: 18000 });
    await svc.updateInventorySettings(id, {
      continueSellingWhenOutOfStock: true,
    });
    await svc.updateVariant(id, { weightGrams: 450 });
    const s = (await svc.getInventorySettings([id])).get(id)!;
    expect(s.costSatang).toBe(18000);
    expect(s.continueSellingWhenOutOfStock).toBe(true);
    const v = (await svc.getProduct(productId))!.variants.find(
      (x) => x.id === id,
    )!;
    expect(v.weightGrams).toBe(450);
    expect(v.priceSatang).toBe(50000);
    await svc.updateInventorySettings(id, { costSatang: null });
    expect(
      (await svc.getInventorySettings([id])).get(id)!.costSatang,
    ).toBeNull();
  });

  it("rejects a negative cost and a fractional weight", async () => {
    await expect(
      svc.updateInventorySettings(ids["TOTE-S"], { costSatang: -1 }),
    ).rejects.toBeInstanceOf(ShopValidationError);
    await expect(
      svc.updateVariant(ids["TOTE-S"], { weightGrams: 1.5 }),
    ).rejects.toBeInstanceOf(ShopValidationError);
  });

  it("keeps cost out of the product graph storefronts load", async () => {
    await svc.updateInventorySettings(ids["TOTE-S"], { costSatang: 18000 });
    const json = JSON.stringify(await svc.getProduct(productId));
    expect(json).not.toContain("18000");
    expect(json).not.toContain("costSatang");
  });
});
