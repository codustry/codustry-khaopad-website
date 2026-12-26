/**
 * Admin API product and inventory resources.
 *
 * Reads: products (with variants and stock embedded) and inventory rows
 * per SKU. Write: set the absolute on-hand count for a SKU at the
 * default location, last writer by `observed_at` wins.
 *
 * Kept free of request handling so other callers (routes, an MCP
 * server, connectors) can reuse it.
 */
import { drizzle } from "drizzle-orm/d1";
import {
  and,
  asc,
  desc,
  eq,
  gt,
  gte,
  inArray,
  isNotNull,
  lt,
  or,
  type SQL,
} from "drizzle-orm";
import {
  shopInventoryItems,
  shopInventoryLevels,
  shopProductLocalizations,
  shopProductVariants,
  shopProducts,
} from "$plugins/shop/schema";
import { listProductMediaFor } from "$plugins/shop/product-media";
import { storefrontGallery } from "$lib/shop/gallery";
import { AdminApiError } from "./errors";
import { sourcesForProducts } from "$lib/server/connectors/product-sync/engine";
import type { ConnectorProductRow } from "$lib/server/connectors/product-sync/schema";
import type { ProductSyncSettings } from "$lib/server/connectors/product-sync/ownership";
import {
  cursorWhere,
  pageFromRows,
  type ListParams,
  type Page,
} from "./pagination";

export const DEFAULT_LOCATION = "default";

function sourceShape(
  rows: ConnectorProductRow[] | undefined,
  settings: ProductSyncSettings,
) {
  if (!rows?.length) return null;
  const synced = rows.map((r) => r.syncedAt).filter(Boolean) as string[];
  return {
    kind: "tonbab",
    tonbab_product_ids: rows.map((r) => r.externalId),
    synced_at: synced.sort().at(-1) ?? null,
    hidden_by_source: rows.some((r) => Boolean(r.hiddenBySourceAt)),
    price_owner: settings.priceOwner,
    sync_title_description:
      rows.length === 1 &&
      (rows[0].syncTitleDescription ?? settings.syncTitleDescription),
  };
}

const PRODUCT_STATUSES = ["draft", "active", "archived"] as const;

type StockRow = { tracked: boolean; onHand: number; reserved: number };

function stockShape(s: StockRow | undefined) {
  if (!s) return { tracked: false, on_hand: 0, reserved: 0, available: 0 };
  return {
    tracked: s.tracked,
    on_hand: s.onHand,
    reserved: s.reserved,
    available: s.onHand - s.reserved,
  };
}

async function stockByVariant(
  d1: D1Database,
  variantIds: string[],
): Promise<
  Map<string, StockRow & { updatedAt: string | null; itemId: string }>
> {
  if (variantIds.length === 0) return new Map();
  const rows = await drizzle(d1)
    .select({
      variantId: shopInventoryItems.variantId,
      itemId: shopInventoryItems.id,
      tracked: shopInventoryItems.tracked,
      onHand: shopInventoryLevels.onHand,
      reserved: shopInventoryLevels.reserved,
      updatedAt: shopInventoryLevels.updatedAt,
    })
    .from(shopInventoryItems)
    .leftJoin(
      shopInventoryLevels,
      and(
        eq(shopInventoryLevels.itemId, shopInventoryItems.id),
        eq(shopInventoryLevels.locationId, DEFAULT_LOCATION),
      ),
    )
    .where(inArray(shopInventoryItems.variantId, variantIds))
    .all();
  return new Map(
    rows.map((r) => [
      r.variantId,
      {
        itemId: r.itemId,
        tracked: r.tracked,
        onHand: r.onHand ?? 0,
        reserved: r.reserved ?? 0,
        updatedAt: r.updatedAt ?? null,
      },
    ]),
  );
}

export async function listProducts(
  d1: D1Database,
  params: ListParams,
  filters: { status: string | null; sku: string | null },
): Promise<Page<unknown>> {
  const db = drizzle(d1);
  const where: SQL[] = [];
  if (params.updatedSince)
    where.push(gte(shopProducts.updatedAt, params.updatedSince));
  if (filters.status) {
    if (!(PRODUCT_STATUSES as readonly string[]).includes(filters.status)) {
      throw new AdminApiError(
        400,
        "invalid_request",
        `Unknown status: ${filters.status}.`,
        {
          param: "status",
          allowed: PRODUCT_STATUSES,
        },
      );
    }
    where.push(
      eq(
        shopProducts.status,
        filters.status as (typeof PRODUCT_STATUSES)[number],
      ),
    );
  }
  if (filters.sku) {
    const owners = await db
      .select({ productId: shopProductVariants.productId })
      .from(shopProductVariants)
      .where(eq(shopProductVariants.sku, filters.sku))
      .all();
    if (owners.length === 0)
      return { data: [], has_more: false, next_cursor: null };
    where.push(
      inArray(
        shopProducts.id,
        owners.map((o) => o.productId),
      ),
    );
  }
  const cw = cursorWhere(params, shopProducts.updatedAt, shopProducts.id, {
    gt,
    lt,
    eq,
    and,
    or,
  });
  if (cw) where.push(cw);
  const ascending = params.order === "asc";
  const rows = await db
    .select()
    .from(shopProducts)
    .where(where.length ? and(...where) : undefined)
    .orderBy(
      ascending ? asc(shopProducts.updatedAt) : desc(shopProducts.updatedAt),
      ascending ? asc(shopProducts.id) : desc(shopProducts.id),
    )
    .limit(params.limit + 1)
    .all();
  const page = pageFromRows(rows, params, (r) => ({ u: r.updatedAt, i: r.id }));
  return {
    data: await serializeProducts(d1, page.rows),
    has_more: page.has_more,
    next_cursor: page.next_cursor,
  };
}

export async function getProduct(
  d1: D1Database,
  id: string,
): Promise<unknown | null> {
  const row = await drizzle(d1)
    .select()
    .from(shopProducts)
    .where(or(eq(shopProducts.id, id), eq(shopProducts.slug, id)))
    .limit(1)
    .get();
  if (!row) return null;
  return (await serializeProducts(d1, [row]))[0];
}

async function serializeProducts(
  d1: D1Database,
  rows: (typeof shopProducts.$inferSelect)[],
): Promise<unknown[]> {
  if (rows.length === 0) return [];
  const db = drizzle(d1);
  const ids = rows.map((r) => r.id);
  const [locs, variants] = await Promise.all([
    db
      .select()
      .from(shopProductLocalizations)
      .where(inArray(shopProductLocalizations.productId, ids))
      .all(),
    db
      .select()
      .from(shopProductVariants)
      .where(inArray(shopProductVariants.productId, ids))
      .orderBy(asc(shopProductVariants.position), asc(shopProductVariants.id))
      .all(),
  ]);
  const [stock, galleries, sources] = await Promise.all([
    stockByVariant(
      d1,
      variants.map((v) => v.id),
    ),
    listProductMediaFor(d1, ids),
    sourcesForProducts(d1, ids),
  ]);
  return rows.map((p) => {
    const title: Record<string, string> = {};
    for (const l of locs) if (l.productId === p.id) title[l.locale] = l.title;
    return {
      id: p.id,
      handle: p.slug,
      status: p.status,
      title,
      vendor: p.vendor ?? null,
      product_type: p.productType ?? null,
      is_bundle: Boolean(p.isBundle),
      created_at: p.createdAt,
      updated_at: p.updatedAt,
      published_at: p.publishedAt ?? null,
      // Gallery in display order (0057); the first image is the featured
      // one. A product with no gallery rows lists its featured image.
      // `url` is a path on the site's own origin.
      images: storefrontGallery(
        galleries.get(p.id) ?? [],
        p.featuredMediaId,
      ).map((img, position) => ({
        media_id: img.mediaId,
        position,
        alt: img.alt,
        url: `/api/media/${img.mediaId}`,
      })),
      // Product sync (contracts/connectors/product-sync.md §4): the
      // Tonbab products feeding this one, or null when not linked.
      source: sourceShape(sources.byProduct.get(p.id), sources.settings),
      variants: variants
        .filter((v) => v.productId === p.id)
        .map((v) => ({
          id: v.id,
          sku: v.sku ?? null,
          barcode: v.barcode ?? null,
          title: v.titleCached,
          price_satang: v.priceSatang,
          compare_at_satang: v.compareAtSatang ?? null,
          taxable: v.taxable,
          requires_shipping: v.requiresShipping,
          weight_grams: v.weightGrams ?? null,
          status: v.status,
          inventory: stockShape(stock.get(v.id)),
          tonbab_variant_id: sources.variantExternal.get(v.id) ?? null,
        })),
    };
  });
}

export function inventoryShape(r: {
  sku: string;
  variantId: string;
  tracked: boolean;
  onHand: number;
  reserved: number;
  updatedAt: string | null;
}) {
  return {
    sku: r.sku,
    variant_id: r.variantId,
    tracked: r.tracked,
    on_hand: r.onHand,
    reserved: r.reserved,
    available: r.onHand - r.reserved,
    updated_at: r.updatedAt,
  };
}

const inventorySelect = {
  sku: shopProductVariants.sku,
  variantId: shopProductVariants.id,
  itemId: shopInventoryItems.id,
  tracked: shopInventoryItems.tracked,
  onHand: shopInventoryLevels.onHand,
  reserved: shopInventoryLevels.reserved,
  updatedAt: shopInventoryLevels.updatedAt,
  observedAt: shopInventoryLevels.observedAt,
};

function inventoryBase(d1: D1Database) {
  return drizzle(d1)
    .select(inventorySelect)
    .from(shopInventoryLevels)
    .innerJoin(
      shopInventoryItems,
      eq(shopInventoryItems.id, shopInventoryLevels.itemId),
    )
    .innerJoin(
      shopProductVariants,
      eq(shopProductVariants.id, shopInventoryItems.variantId),
    );
}

export async function listInventory(
  d1: D1Database,
  params: ListParams,
  filters: { skus: string[] | null },
): Promise<Page<unknown>> {
  const where: SQL[] = [
    eq(shopInventoryLevels.locationId, DEFAULT_LOCATION),
    isNotNull(shopProductVariants.sku),
  ];
  if (filters.skus) {
    if (filters.skus.length > 100) {
      throw new AdminApiError(
        400,
        "invalid_request",
        "At most 100 SKUs per request.",
        { param: "sku" },
      );
    }
    where.push(inArray(shopProductVariants.sku, filters.skus));
  }
  if (params.updatedSince)
    where.push(gte(shopInventoryLevels.updatedAt, params.updatedSince));
  const cw = cursorWhere(
    params,
    shopInventoryLevels.updatedAt,
    shopProductVariants.id,
    {
      gt,
      lt,
      eq,
      and,
      or,
    },
  );
  if (cw) where.push(cw);
  const ascending = params.order === "asc";
  const rows = await inventoryBase(d1)
    .where(and(...where))
    .orderBy(
      ascending
        ? asc(shopInventoryLevels.updatedAt)
        : desc(shopInventoryLevels.updatedAt),
      ascending ? asc(shopProductVariants.id) : desc(shopProductVariants.id),
    )
    .limit(params.limit + 1)
    .all();
  const page = pageFromRows(rows, params, (r) => ({
    u: r.updatedAt ?? "",
    i: r.variantId,
  }));
  return {
    data: page.rows.map((r) =>
      inventoryShape({
        sku: r.sku as string,
        variantId: r.variantId,
        tracked: r.tracked,
        onHand: r.onHand,
        reserved: r.reserved,
        updatedAt: r.updatedAt,
      }),
    ),
    has_more: page.has_more,
    next_cursor: page.next_cursor,
  };
}

export type SetOnHandInput = {
  sku: string;
  onHand: number;
  observedAt: string | null;
};

export type SetOnHandResult = ReturnType<typeof inventoryShape> & {
  previous_on_hand: number;
  applied: boolean;
  reason?: "stale_observed_at";
};

/** Validate one `{on_hand, observed_at, …}` body; returns normalised input. */
export function parseSetOnHandBody(sku: string, body: unknown): SetOnHandInput {
  if (!body || typeof body !== "object") {
    throw new AdminApiError(
      400,
      "invalid_request",
      "Body must be a JSON object.",
    );
  }
  const b = body as Record<string, unknown>;
  const onHand = b.on_hand;
  if (
    typeof onHand !== "number" ||
    !Number.isInteger(onHand) ||
    onHand < 0 ||
    onHand > 1_000_000_000
  ) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "on_hand must be a non-negative integer.",
      {
        field: "on_hand",
      },
    );
  }
  let observedAt: string | null = null;
  if (b.observed_at !== undefined && b.observed_at !== null) {
    if (typeof b.observed_at !== "string") {
      throw new AdminApiError(
        400,
        "invalid_request",
        "observed_at must be an ISO-8601 string.",
        {
          field: "observed_at",
        },
      );
    }
    const t = Date.parse(b.observed_at);
    if (Number.isNaN(t)) {
      throw new AdminApiError(
        400,
        "invalid_request",
        "observed_at must be an ISO-8601 string.",
        {
          field: "observed_at",
        },
      );
    }
    observedAt = new Date(t).toISOString();
  }
  const trimmed = sku.trim();
  if (!trimmed) {
    throw new AdminApiError(400, "invalid_request", "SKU is required.", {
      field: "sku",
    });
  }
  return { sku: trimmed, onHand, observedAt };
}

/**
 * Set the absolute on-hand count for a SKU at the default location.
 *
 * `reserved` is untouched; `available = on_hand − reserved` may go
 * negative if the stock master reports fewer units than are held for
 * pending carts, which is the honest answer. An `observed_at` older than
 * the newest one already applied is ignored (`applied: false`), so
 * out-of-order deliveries cannot roll stock back. A missing
 * `observed_at` always applies and leaves the stored one unchanged.
 */
export async function setOnHand(
  d1: D1Database,
  input: SetOnHandInput,
): Promise<SetOnHandResult> {
  const db = drizzle(d1);
  const variant = await db
    .select({ id: shopProductVariants.id, sku: shopProductVariants.sku })
    .from(shopProductVariants)
    .where(eq(shopProductVariants.sku, input.sku))
    .limit(1)
    .get();
  if (!variant) {
    throw new AdminApiError(
      404,
      "sku_not_found",
      `No variant has SKU ${input.sku}.`,
      {
        sku: input.sku,
      },
    );
  }
  const item = await db
    .select()
    .from(shopInventoryItems)
    .where(eq(shopInventoryItems.variantId, variant.id))
    .limit(1)
    .get();
  if (!item || !item.tracked) {
    throw new AdminApiError(
      409,
      "not_tracked",
      `Stock is not tracked for SKU ${input.sku}.`,
      {
        sku: input.sku,
      },
    );
  }

  // Make sure the default-location row exists (the AFTER INSERT trigger
  // stamps updated_at).
  await d1
    .prepare(
      `INSERT INTO shop_inventory_levels (item_id, location_id, on_hand, reserved)
       VALUES (?1, ?2, 0, 0)
       ON CONFLICT(item_id, location_id) DO NOTHING`,
    )
    .bind(item.id, DEFAULT_LOCATION)
    .run();

  const before = await d1
    .prepare(
      `SELECT on_hand, reserved, observed_at FROM shop_inventory_levels
       WHERE item_id = ?1 AND location_id = ?2`,
    )
    .bind(item.id, DEFAULT_LOCATION)
    .first<{ on_hand: number; reserved: number; observed_at: string | null }>();
  const previous = before?.on_hand ?? 0;

  // One conditional statement decides and writes, so two concurrent
  // pushes cannot both apply out of order.
  const res = input.observedAt
    ? await d1
        .prepare(
          `UPDATE shop_inventory_levels
           SET on_hand = ?3, observed_at = ?4
           WHERE item_id = ?1 AND location_id = ?2
             AND (observed_at IS NULL OR observed_at <= ?4)`,
        )
        .bind(item.id, DEFAULT_LOCATION, input.onHand, input.observedAt)
        .run()
    : await d1
        .prepare(
          `UPDATE shop_inventory_levels SET on_hand = ?3
           WHERE item_id = ?1 AND location_id = ?2`,
        )
        .bind(item.id, DEFAULT_LOCATION, input.onHand)
        .run();
  const applied = (res.meta?.changes ?? 0) > 0;

  const after = await inventoryBase(d1)
    .where(
      and(
        eq(shopInventoryLevels.itemId, item.id),
        eq(shopInventoryLevels.locationId, DEFAULT_LOCATION),
      ),
    )
    .get();

  const shape = inventoryShape({
    sku: input.sku,
    variantId: variant.id,
    tracked: item.tracked,
    onHand: after?.onHand ?? input.onHand,
    reserved: after?.reserved ?? 0,
    updatedAt: after?.updatedAt ?? null,
  });
  return {
    ...shape,
    previous_on_hand: applied ? previous : shape.on_hand,
    applied,
    ...(applied ? {} : { reason: "stale_observed_at" as const }),
  };
}
