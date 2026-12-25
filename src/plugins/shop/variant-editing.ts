/**
 * Changing the variant structure of an existing product: add an option,
 * add or remove option values, add a variant, archive / restore / delete
 * a variant.
 *
 * Until now options and variants could only be set when a product was
 * created. The rules these functions enforce:
 *
 * - Every variant names exactly one value of every option, and no two
 *   variants (active or archived) share a combination. Adding a
 *   combination that an archived variant already has is refused with a
 *   pointer to restoring it, so history is never duplicated.
 * - A variant that orders, carts or bundles point at is never deleted;
 *   it can only be archived. Order lines keep resolving to it (the
 *   order-item FK is RESTRICT for this reason).
 * - A product always keeps at least one active variant.
 * - An option value in use by any variant cannot be removed; archiving
 *   those variants is the way to retire it from the storefront.
 *
 * Writes that touch more than one row run in one `d1.batch()`, which D1
 * executes as a single transaction.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray } from "drizzle-orm";
import { nanoid } from "nanoid";
import { markProductChanged } from "$lib/server/shop/cache-purge";
import {
  MAX_OPTIONS,
  MAX_OPTION_VALUES,
  MAX_VARIANTS,
} from "$lib/shop/variant-matrix";
import {
  shopInventoryItems,
  shopProductOptionValues,
  shopProductOptions,
  shopProductVariantOptions,
  shopProductVariants,
  shopProducts,
} from "./schema";
import { ShopValidationError, computeVariantTitle } from "./service";

const MAX_NAME = 100;

export type NewVariantInput = {
  /** One value id per option of the product. */
  optionValueIds: string[];
  priceSatang: number;
  compareAtSatang?: number | null;
  sku?: string | null;
  barcode?: string | null;
  mediaId?: string | null;
  weightGrams?: number | null;
  costSatang?: number | null;
  initialOnHand?: number;
};

export type VariantUsage = {
  /** Order lines (any order status) naming this variant. */
  orders: number;
  /** Cart lines naming this variant. */
  carts: number;
  /** Bundles that use this variant as a component. */
  bundles: number;
};

type Db = ReturnType<typeof drizzle>;

/** The product's options, values and variants with their combinations. */
async function loadStructure(db: Db, productId: string) {
  const product = await db
    .select({ id: shopProducts.id })
    .from(shopProducts)
    .where(eq(shopProducts.id, productId))
    .get();
  if (!product) throw new ShopValidationError(`Product ${productId} not found`);
  const options = await db
    .select()
    .from(shopProductOptions)
    .where(eq(shopProductOptions.productId, productId))
    .all();
  options.sort((a, b) => a.position - b.position);
  const values = options.length
    ? await db
        .select()
        .from(shopProductOptionValues)
        .where(
          inArray(
            shopProductOptionValues.optionId,
            options.map((o) => o.id),
          ),
        )
        .all()
    : [];
  const variants = await db
    .select({
      id: shopProductVariants.id,
      status: shopProductVariants.status,
      position: shopProductVariants.position,
    })
    .from(shopProductVariants)
    .where(eq(shopProductVariants.productId, productId))
    .all();
  const links = variants.length
    ? await db
        .select()
        .from(shopProductVariantOptions)
        .where(
          inArray(
            shopProductVariantOptions.variantId,
            variants.map((v) => v.id),
          ),
        )
        .all()
    : [];
  const comboOf = new Map<string, string[]>();
  for (const v of variants) comboOf.set(v.id, []);
  for (const l of links) comboOf.get(l.variantId)?.push(l.optionValueId);
  return { options, values, variants, comboOf };
}

type Structure = Awaited<ReturnType<typeof loadStructure>>;

/** Order-independent key for a set of option value ids. */
export function comboSignature(optionValueIds: readonly string[]): string {
  return [...optionValueIds].sort().join("|");
}

function valueLookup(s: Structure) {
  const position = new Map(s.options.map((o) => [o.id, o.position]));
  return new Map(
    s.values.map((v) => [
      v.id,
      { value: v.value, optionPosition: position.get(v.optionId) ?? 0 },
    ]),
  );
}

function cleanName(raw: string, field: string, label: string): string {
  const name = String(raw ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) throw new ShopValidationError(`${label} is required`, field);
  if ([...name].length > MAX_NAME) {
    throw new ShopValidationError(
      `${label} must be ${MAX_NAME} characters or fewer`,
      field,
    );
  }
  return name;
}

// ─── Options and values ─────────────────────────────────────

/** Adds a value to one of the product's options, at the end. */
export async function addOptionValue(
  d1: D1Database,
  productId: string,
  optionId: string,
  rawValue: string,
): Promise<{ id: string; value: string }> {
  const db = drizzle(d1);
  const s = await loadStructure(db, productId);
  const option = s.options.find((o) => o.id === optionId);
  if (!option) {
    throw new ShopValidationError("Unknown option for this product", "option");
  }
  const value = cleanName(rawValue, "option_value", "Option value");
  const existing = s.values.filter((v) => v.optionId === optionId);
  if (
    existing.some(
      (v) => v.value.toLocaleLowerCase() === value.toLocaleLowerCase(),
    )
  ) {
    throw new ShopValidationError(
      `"${value}" is already a value of ${option.name}`,
      "option_value",
    );
  }
  if (existing.length >= MAX_OPTION_VALUES) {
    throw new ShopValidationError(
      `${option.name} already has ${MAX_OPTION_VALUES} values`,
      "option_value",
    );
  }
  const id = nanoid();
  const sortOrder = existing.reduce((n, v) => Math.max(n, v.sortOrder), -1) + 1;
  await db
    .insert(shopProductOptionValues)
    .values({ id, optionId, value, sortOrder });
  markProductChanged(productId);
  return { id, value };
}

/**
 * Removes an option value that no variant uses. The last value of an
 * option cannot be removed (every variant needs one).
 */
export async function removeOptionValue(
  d1: D1Database,
  productId: string,
  valueId: string,
): Promise<void> {
  const db = drizzle(d1);
  const s = await loadStructure(db, productId);
  const value = s.values.find((v) => v.id === valueId);
  if (!value) {
    throw new ShopValidationError(
      "Unknown option value for this product",
      "option_value",
    );
  }
  const users = [...s.comboOf.values()].filter((c) =>
    c.includes(valueId),
  ).length;
  if (users > 0) {
    throw new ShopValidationError(
      `"${value.value}" is used by ${users} variant${users === 1 ? "" : "s"}. Archive those variants instead.`,
      "option_value",
    );
  }
  if (s.values.filter((v) => v.optionId === value.optionId).length <= 1) {
    throw new ShopValidationError(
      "An option needs at least one value",
      "option_value",
    );
  }
  await db
    .delete(shopProductOptionValues)
    .where(eq(shopProductOptionValues.id, valueId));
  markProductChanged(productId);
}

/**
 * Adds a new option (up to three) with its first value. Every existing
 * variant takes that value, so combinations stay unique, and variant
 * titles are refreshed ("M" → "M / Cotton").
 */
export async function addOption(
  d1: D1Database,
  productId: string,
  rawName: string,
  rawFirstValue: string,
): Promise<{ optionId: string; valueId: string }> {
  const db = drizzle(d1);
  const s = await loadStructure(db, productId);
  const name = cleanName(rawName, "option_name", "Option name");
  const firstValue = cleanName(rawFirstValue, "option_value", "Option value");
  if (s.options.length >= MAX_OPTIONS) {
    throw new ShopValidationError(
      `A product can have at most ${MAX_OPTIONS} options`,
      "option_name",
    );
  }
  if (
    s.options.some(
      (o) => o.name.toLocaleLowerCase() === name.toLocaleLowerCase(),
    )
  ) {
    throw new ShopValidationError(
      `This product already has an option called ${name}`,
      "option_name",
    );
  }
  const optionId = nanoid();
  const valueId = nanoid();
  const position = s.options.reduce((n, o) => Math.max(n, o.position), 0) + 1;
  const lookup = valueLookup(s);
  lookup.set(valueId, { value: firstValue, optionPosition: position });

  const statements: D1PreparedStatement[] = [
    d1
      .prepare(
        `INSERT INTO shop_product_options (id, product_id, name, position) VALUES (?1, ?2, ?3, ?4)`,
      )
      .bind(optionId, productId, name, position),
    d1
      .prepare(
        `INSERT INTO shop_product_option_values (id, option_id, value, sort_order) VALUES (?1, ?2, ?3, 0)`,
      )
      .bind(valueId, optionId, firstValue),
  ];
  for (const v of s.variants) {
    const combo = [...(s.comboOf.get(v.id) ?? []), valueId];
    statements.push(
      d1
        .prepare(
          `INSERT INTO shop_product_variant_options (variant_id, option_value_id) VALUES (?1, ?2)`,
        )
        .bind(v.id, valueId),
      d1
        .prepare(
          `UPDATE shop_product_variants SET title_cached = ?1 WHERE id = ?2`,
        )
        .bind(computeVariantTitle(combo, lookup), v.id),
    );
  }
  await d1.batch(statements);
  markProductChanged(productId);
  return { optionId, valueId };
}

// ─── Variants ───────────────────────────────────────────────

function checkMoney(
  value: number | null | undefined,
  field: string,
  label: string,
  allowZero = false,
): number | null {
  if (value == null) return null;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || (!allowZero && n === 0)) {
    throw new ShopValidationError(`${label} must be a positive amount`, field);
  }
  return n;
}

/**
 * Adds a variant for a combination the product does not have yet. It
 * gets an inventory item with `initialOnHand` units at the default
 * location, like the variants createProduct makes.
 */
export async function addVariant(
  d1: D1Database,
  productId: string,
  input: NewVariantInput,
): Promise<string> {
  const db = drizzle(d1);
  const s = await loadStructure(db, productId);
  if (s.options.length === 0) {
    throw new ShopValidationError(
      "Add an option (such as Size) before adding variants",
      "option_name",
    );
  }
  if (s.variants.length >= MAX_VARIANTS) {
    throw new ShopValidationError(
      `A product can have at most ${MAX_VARIANTS} variants`,
      "variants",
    );
  }
  const ids = [...new Set(input.optionValueIds)];
  const valueById = new Map(s.values.map((v) => [v.id, v]));
  const perOption = new Map<string, string>();
  for (const id of ids) {
    const value = valueById.get(id);
    if (!value) {
      throw new ShopValidationError(
        "Unknown option value for this product",
        "option_value",
      );
    }
    if (perOption.has(value.optionId)) {
      throw new ShopValidationError(
        "Pick one value for each option",
        "option_value",
      );
    }
    perOption.set(value.optionId, id);
  }
  const missing = s.options.find((o) => !perOption.has(o.id));
  if (missing) {
    throw new ShopValidationError(
      `Pick a value for ${missing.name}`,
      "option_value",
    );
  }
  const signature = comboSignature(ids);
  for (const v of s.variants) {
    if (comboSignature(s.comboOf.get(v.id) ?? []) === signature) {
      throw new ShopValidationError(
        v.status === "archived"
          ? "An archived variant already has these options. Restore it instead."
          : "A variant with these options already exists",
        "option_value",
      );
    }
  }

  const priceSatang = checkMoney(input.priceSatang, "priceSatang", "Price");
  if (priceSatang === null) {
    throw new ShopValidationError("Price is required", "priceSatang");
  }
  const compareAtSatang = checkMoney(
    input.compareAtSatang,
    "compareAtSatang",
    "Compare-at price",
  );
  const costSatang = checkMoney(
    input.costSatang,
    "costSatang",
    "Cost per item",
    true,
  );
  const onHand = input.initialOnHand ?? 0;
  if (!Number.isSafeInteger(onHand) || onHand < 0 || onHand > 1_000_000) {
    throw new ShopValidationError(
      "Stock must be a whole number of 0 or more",
      "initialOnHand",
    );
  }
  const weight = input.weightGrams ?? null;
  if (weight !== null && (!Number.isSafeInteger(weight) || weight < 0)) {
    throw new ShopValidationError(
      "Weight must be a whole number of grams",
      "weightGrams",
    );
  }
  const sku = input.sku?.trim().slice(0, 64) || null;
  if (sku) {
    const taken = await db
      .select({ id: shopProductVariants.id })
      .from(shopProductVariants)
      .where(eq(shopProductVariants.sku, sku))
      .get();
    if (taken) {
      throw new ShopValidationError(
        `SKU "${sku}" is already used by another variant.`,
        "sku",
      );
    }
  }

  const variantId = nanoid();
  const itemId = nanoid();
  const position = s.variants.reduce((n, v) => Math.max(n, v.position), 0) + 1;
  const title = computeVariantTitle(ids, valueLookup(s));
  const statements: D1PreparedStatement[] = [
    d1
      .prepare(
        `INSERT INTO shop_product_variants (id, product_id, sku, barcode, status, title_cached, price_satang, compare_at_satang, weight_grams, position, media_id)
         VALUES (?1, ?2, ?3, ?4, 'active', ?5, ?6, ?7, ?8, ?9, ?10)`,
      )
      .bind(
        variantId,
        productId,
        sku,
        input.barcode?.trim().slice(0, 64) || null,
        title,
        priceSatang,
        compareAtSatang,
        weight,
        position,
        input.mediaId?.trim() || null,
      ),
    ...ids.map((id) =>
      d1
        .prepare(
          `INSERT INTO shop_product_variant_options (variant_id, option_value_id) VALUES (?1, ?2)`,
        )
        .bind(variantId, id),
    ),
    d1
      .prepare(
        `INSERT INTO shop_inventory_items (id, variant_id, tracked, cost_satang, continue_selling_when_out_of_stock) VALUES (?1, ?2, 1, ?3, 0)`,
      )
      .bind(itemId, variantId, costSatang),
    d1
      .prepare(
        `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved) VALUES (?1, 'default', ?2, 0)`,
      )
      .bind(itemId, onHand),
    d1
      .prepare(`UPDATE shop_products SET updated_at = ?1 WHERE id = ?2`)
      .bind(new Date().toISOString(), productId),
  ];
  try {
    await d1.batch(statements);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("UNIQUE") && msg.includes("sku")) {
      throw new ShopValidationError(
        `SKU "${sku}" is already used by another variant.`,
        "sku",
      );
    }
    throw err;
  }
  markProductChanged(productId);
  return variantId;
}

async function ownVariant(db: Db, productId: string, variantId: string) {
  const row = await db
    .select({
      id: shopProductVariants.id,
      status: shopProductVariants.status,
    })
    .from(shopProductVariants)
    .where(
      and(
        eq(shopProductVariants.id, variantId),
        eq(shopProductVariants.productId, productId),
      ),
    )
    .get();
  if (!row) {
    throw new ShopValidationError(
      "Unknown variant for this product",
      "variant",
    );
  }
  return row;
}

async function activeCount(db: Db, productId: string): Promise<number> {
  const rows = await db
    .select({ id: shopProductVariants.id })
    .from(shopProductVariants)
    .where(
      and(
        eq(shopProductVariants.productId, productId),
        eq(shopProductVariants.status, "active"),
      ),
    )
    .all();
  return rows.length;
}

async function setStatus(
  d1: D1Database,
  productId: string,
  variantId: string,
  status: "active" | "archived",
): Promise<void> {
  await d1.batch([
    d1
      .prepare(`UPDATE shop_product_variants SET status = ?1 WHERE id = ?2`)
      .bind(status, variantId),
    d1
      .prepare(`UPDATE shop_products SET updated_at = ?1 WHERE id = ?2`)
      .bind(new Date().toISOString(), productId),
  ]);
  markProductChanged(productId);
}

/**
 * Hides a variant from the storefront and from new carts. Orders and
 * reports keep resolving to it. The last active variant cannot be
 * archived (archive the product instead).
 */
export async function archiveVariant(
  d1: D1Database,
  productId: string,
  variantId: string,
): Promise<void> {
  const db = drizzle(d1);
  const v = await ownVariant(db, productId, variantId);
  if (v.status === "archived") return;
  if ((await activeCount(db, productId)) <= 1) {
    throw new ShopValidationError(
      "A product needs at least one active variant. Archive the product instead.",
      "variant",
    );
  }
  await setStatus(d1, productId, variantId, "archived");
}

/** Makes an archived variant sellable again. */
export async function restoreVariant(
  d1: D1Database,
  productId: string,
  variantId: string,
): Promise<void> {
  const db = drizzle(d1);
  const v = await ownVariant(db, productId, variantId);
  if (v.status === "active") return;
  await setStatus(d1, productId, variantId, "active");
}

/** How many orders, carts and bundles point at each variant. */
export async function variantUsage(
  d1: D1Database,
  variantIds: string[],
): Promise<Map<string, VariantUsage>> {
  const out = new Map<string, VariantUsage>();
  for (const id of variantIds) out.set(id, { orders: 0, carts: 0, bundles: 0 });
  if (variantIds.length === 0) return out;
  const count = async (sql: string, key: keyof VariantUsage, ids: string[]) => {
    const marks = ids.map((_, i) => `?${i + 1}`).join(", ");
    const { results } = await d1
      .prepare(sql.replace("$IDS", marks))
      .bind(...ids)
      .all<{ id: string; n: number }>();
    for (const r of results ?? []) {
      const u = out.get(r.id);
      if (u) u[key] = Number(r.n);
    }
  };
  for (let i = 0; i < variantIds.length; i += 90) {
    const ids = variantIds.slice(i, i + 90);
    await count(
      `SELECT variant_id AS id, COUNT(DISTINCT order_id) AS n FROM shop_order_items WHERE variant_id IN ($IDS) GROUP BY variant_id`,
      "orders",
      ids,
    );
    await count(
      `SELECT variant_id AS id, COUNT(*) AS n FROM shop_cart_items WHERE variant_id IN ($IDS) GROUP BY variant_id`,
      "carts",
      ids,
    );
    await count(
      `SELECT component_variant_id AS id, COUNT(*) AS n FROM shop_bundle_components WHERE component_variant_id IN ($IDS) GROUP BY component_variant_id`,
      "bundles",
      ids,
    );
  }
  return out;
}

export function isDeletable(u: VariantUsage | undefined): boolean {
  return !u || (u.orders === 0 && u.carts === 0 && u.bundles === 0);
}

/**
 * Deletes a variant nothing refers to, with its option links and stock
 * rows. A variant on an order, in a cart or inside a bundle is refused
 * with a message to archive it instead.
 */
export async function deleteVariant(
  d1: D1Database,
  productId: string,
  variantId: string,
): Promise<void> {
  const db = drizzle(d1);
  const v = await ownVariant(db, productId, variantId);
  const usage = (await variantUsage(d1, [variantId])).get(variantId);
  if (usage && usage.orders > 0) {
    throw new ShopValidationError(
      `This variant is on ${usage.orders} order${usage.orders === 1 ? "" : "s"}, so it can't be deleted. Archive it instead.`,
      "variant",
    );
  }
  if (usage && (usage.carts > 0 || usage.bundles > 0)) {
    throw new ShopValidationError(
      usage.bundles > 0
        ? "This variant is part of a bundle, so it can't be deleted. Archive it instead."
        : "This variant is in a shopper's cart, so it can't be deleted. Archive it instead.",
      "variant",
    );
  }
  if (v.status === "active" && (await activeCount(db, productId)) <= 1) {
    throw new ShopValidationError(
      "A product needs at least one active variant",
      "variant",
    );
  }
  const item = await db
    .select({ id: shopInventoryItems.id })
    .from(shopInventoryItems)
    .where(eq(shopInventoryItems.variantId, variantId))
    .get();
  // Explicit child deletes rather than relying on FK cascades, which a
  // connection without `PRAGMA foreign_keys` would skip.
  const statements: D1PreparedStatement[] = [];
  if (item) {
    statements.push(
      d1
        .prepare(`DELETE FROM shop_inventory_levels WHERE item_id = ?1`)
        .bind(item.id),
      d1
        .prepare(`DELETE FROM shop_inventory_items WHERE id = ?1`)
        .bind(item.id),
    );
  }
  statements.push(
    d1
      .prepare(`DELETE FROM shop_product_variant_options WHERE variant_id = ?1`)
      .bind(variantId),
    d1
      .prepare(
        `DELETE FROM shop_bundle_components WHERE bundle_variant_id = ?1`,
      )
      .bind(variantId),
    d1
      .prepare(`DELETE FROM shop_product_variants WHERE id = ?1`)
      .bind(variantId),
    d1
      .prepare(`UPDATE shop_products SET updated_at = ?1 WHERE id = ?2`)
      .bind(new Date().toISOString(), productId),
  );
  await d1.batch(statements);
  markProductChanged(productId);
}

// ─── Inventory settings (cost, overselling) ─────────────────

export type InventorySettings = {
  costSatang: number | null;
  continueSellingWhenOutOfStock: boolean;
  tracked: boolean;
};

/**
 * Cost and overselling policy per variant. Admin-only data: kept out of
 * `getProduct()`'s graph, which storefront pages also load, so the cost
 * never reaches a shopper's page payload.
 */
export async function getInventorySettings(
  d1: D1Database,
  variantIds: string[],
): Promise<Map<string, InventorySettings>> {
  const out = new Map<string, InventorySettings>();
  if (variantIds.length === 0) return out;
  const db = drizzle(d1);
  for (let i = 0; i < variantIds.length; i += 90) {
    const rows = await db
      .select()
      .from(shopInventoryItems)
      .where(inArray(shopInventoryItems.variantId, variantIds.slice(i, i + 90)))
      .all();
    for (const r of rows) {
      out.set(r.variantId, {
        costSatang: r.costSatang ?? null,
        continueSellingWhenOutOfStock: Boolean(r.continueSellingWhenOutOfStock),
        tracked: Boolean(r.tracked),
      });
    }
  }
  return out;
}

/** Writes only the keys present. Cost may be 0 (a free sample). */
export async function updateInventorySettings(
  d1: D1Database,
  variantId: string,
  fields: {
    costSatang?: number | null;
    continueSellingWhenOutOfStock?: boolean;
  },
): Promise<void> {
  const set: Partial<typeof shopInventoryItems.$inferInsert> = {};
  if ("costSatang" in fields) {
    set.costSatang = checkMoney(
      fields.costSatang,
      "costSatang",
      "Cost per item",
      true,
    );
  }
  if ("continueSellingWhenOutOfStock" in fields) {
    set.continueSellingWhenOutOfStock = Boolean(
      fields.continueSellingWhenOutOfStock,
    );
  }
  if (Object.keys(set).length === 0) return;
  const db = drizzle(d1);
  const item = await db
    .select({ id: shopInventoryItems.id })
    .from(shopInventoryItems)
    .where(eq(shopInventoryItems.variantId, variantId))
    .get();
  if (!item) {
    // Bundle variants and very old rows may have no item yet.
    await db.insert(shopInventoryItems).values({
      id: nanoid(),
      variantId,
      tracked: true,
      costSatang: set.costSatang ?? null,
      continueSellingWhenOutOfStock: set.continueSellingWhenOutOfStock ?? false,
    });
    return;
  }
  await db
    .update(shopInventoryItems)
    .set(set)
    .where(eq(shopInventoryItems.id, item.id));
}
