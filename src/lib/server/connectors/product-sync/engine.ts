/**
 * Product sync engine (contracts/connectors/product-sync.md §3).
 *
 * `processProductPush` handles one signed push: per item it stages the
 * snapshot, enforces revision idempotency, links by SKU on first sight,
 * applies only the fields Tonbab owns (see ownership.ts) and queues
 * draft creation. Heavy work (creating products, copying images) runs as
 * sync jobs (`products.create`, `products.images`), kicked right after
 * the response and otherwise drained by the cron, so a push answers fast
 * and a batch never dies half-way on the Workers budget.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import { siteSettings } from "$lib/server/content/schema";
import type { ContentProvider, WebhookEvent } from "$lib/server/content/types";
import { dispatchEvent } from "$lib/server/webhooks";
import { slugify } from "$lib/utils";
import {
  shopInventoryItems,
  shopProductVariants,
  shopProducts,
} from "$plugins/shop/schema";
import { ShopService, ShopValidationError } from "$plugins/shop/service";
import { loadTaxSettings } from "$plugins/shop/tax";
import {
  addOptionValue,
  addVariant,
  updateInventorySettings,
} from "$plugins/shop/variant-editing";
import { addProductMedia, listProductMedia } from "$plugins/shop/product-media";
import { enqueueJob } from "../jobs";
import { getActiveConnectorByKind } from "../service";
import type { ConnectorRecord } from "../types";
import {
  validateProductSyncItem,
  type ProductSyncItem,
  type ProductSyncResult,
} from "./contract";
import {
  DEFAULT_PRODUCT_SYNC_SETTINGS,
  PRODUCT_SYNC_SETTINGS_KEY,
  effectiveTitleSync,
  normalizeSettings,
  planProductWrites,
  seedFromSnapshot,
  tonbabOwnedFields,
  type ProductSyncSettings,
  type SyncedField,
} from "./ownership";
import {
  connectorProducts,
  connectorVariantLinks,
  type ConnectorProductRow,
} from "./schema";
import { copySourceImage, type MediaUploader } from "./images";

export const CREATE_JOB = "products.create";
export const IMAGES_JOB = "products.images";
/** Drafts per creation job: each is ~15 D1 round-trips. */
export const CREATE_CHUNK = 10;
export const PRODUCT_EVENTS: WebhookEvent[] = [
  "product.created",
  "product.updated",
  "product.deleted",
] as WebhookEvent[];

export type EngineDeps = {
  env: App.Platform["env"];
  content: ContentProvider;
  /** Fire-and-forget hook (waitUntil); defaults to awaiting nothing. */
  background?: (p: Promise<unknown>) => void;
};

// ─── Settings ───────────────────────────────────────────────

export async function loadProductSyncSettings(
  d1: D1Database,
): Promise<ProductSyncSettings> {
  const row = await drizzle(d1)
    .select({ value: siteSettings.value })
    .from(siteSettings)
    .where(eq(siteSettings.key, PRODUCT_SYNC_SETTINGS_KEY))
    .get()
    .catch(() => null);
  if (!row) return { ...DEFAULT_PRODUCT_SYNC_SETTINGS };
  try {
    return normalizeSettings(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_PRODUCT_SYNC_SETTINGS };
  }
}

export async function saveProductSyncSettings(
  d1: D1Database,
  input: Partial<ProductSyncSettings>,
): Promise<ProductSyncSettings> {
  const next = normalizeSettings({
    ...(await loadProductSyncSettings(d1)),
    ...input,
  });
  const value = JSON.stringify(next);
  await drizzle(d1)
    .insert(siteSettings)
    .values({
      key: PRODUCT_SYNC_SETTINGS_KEY,
      value,
      updatedAt: new Date().toISOString(),
    })
    .onConflictDoUpdate({
      target: siteSettings.key,
      set: { value, updatedAt: new Date().toISOString() },
    })
    .run();
  return next;
}

/** The connector may receive product pushes (capability `products.sync`). */
export function productSyncEnabled(c: ConnectorRecord | null): boolean {
  return Boolean(
    c &&
    (c.status === "active" || c.status === "paused" || c.status === "error") &&
    c.capabilities.includes("products.sync"),
  );
}

/** Add product.created/deleted to the connector's subscription (idempotent). */
export async function ensureProductEvents(
  content: ContentProvider,
  connector: ConnectorRecord,
): Promise<void> {
  if (!connector.webhookId) return;
  const hook = await content.getWebhook(connector.webhookId).catch(() => null);
  if (!hook) return;
  const missing = PRODUCT_EVENTS.filter((e) => !hook.events.includes(e));
  if (missing.length === 0) return;
  await content.updateWebhook(hook.id, {
    events: [...hook.events, ...missing],
  });
}

// ─── Push ───────────────────────────────────────────────────

type Ctx = {
  deps: EngineDeps;
  d1: D1Database;
  connector: ConnectorRecord;
  settings: ProductSyncSettings;
  now: string;
  emit: (
    event: "product.created" | "product.updated",
    productId: string,
  ) => void;
};

function makeCtx(
  deps: EngineDeps,
  connector: ConnectorRecord,
  settings: ProductSyncSettings,
): Ctx {
  return {
    deps,
    d1: deps.env.DB,
    connector,
    settings,
    now: new Date().toISOString(),
    // Events a sync caused carry origin_connector, so they are never
    // delivered back to Tonbab (no echo); other subscribers still get them.
    emit: (event, productId) => {
      const p = dispatchEvent(deps.content, {
        event: event as WebhookEvent,
        payload: {
          id: productId,
          product_id: productId,
          origin_connector: connector.id,
        },
      });
      if (deps.background) deps.background(p);
      else void p.catch(() => {});
    },
  };
}

export async function processProductPush(
  deps: EngineDeps,
  connector: ConnectorRecord,
  items: unknown[],
): Promise<{ results: ProductSyncResult[]; queuedJobs: string[] }> {
  const settings = await loadProductSyncSettings(deps.env.DB);
  const ctx = makeCtx(deps, connector, settings);
  await ensureProductEvents(deps.content, connector).catch(() => {});
  const results: ProductSyncResult[] = [];
  const toCreate: string[] = [];
  for (const raw of items) {
    const v = validateProductSyncItem(raw);
    if (!v.ok) {
      results.push({
        tonbab_product_id: v.tonbab_product_id,
        revision: v.revision,
        result: "error",
        code: v.code,
        message: v.message,
        field: v.field,
      });
      continue;
    }
    try {
      const r = await applyItem(ctx, v.item);
      if (r.result === "queued") toCreate.push(v.item.tonbab_product_id);
      results.push(r);
    } catch (err) {
      results.push({
        tonbab_product_id: v.item.tonbab_product_id,
        revision: v.item.revision,
        result: "error",
        code: "INTERNAL",
        message: (err as Error).message.slice(0, 300),
      });
    }
  }
  const queuedJobs = await enqueueCreation(ctx.d1, connector.id, toCreate);
  return { results, queuedJobs };
}

async function enqueueCreation(
  d1: D1Database,
  connectorId: string,
  externalIds: string[],
  manual = false,
): Promise<string[]> {
  const ids: string[] = [];
  for (let i = 0; i < externalIds.length; i += CREATE_CHUNK) {
    const { id } = await enqueueJob(d1, {
      connectorId,
      kind: CREATE_JOB,
      payload: { items: externalIds.slice(i, i + CREATE_CHUNK), manual },
    });
    ids.push(id);
  }
  return ids;
}

async function getRow(
  d1: D1Database,
  connectorId: string,
  externalId: string,
): Promise<ConnectorProductRow | undefined> {
  return drizzle(d1)
    .select()
    .from(connectorProducts)
    .where(
      and(
        eq(connectorProducts.connectorId, connectorId),
        eq(connectorProducts.externalId, externalId),
      ),
    )
    .get();
}

async function patchRow(
  d1: D1Database,
  connectorId: string,
  externalId: string,
  set: Partial<typeof connectorProducts.$inferInsert>,
): Promise<void> {
  await drizzle(d1)
    .update(connectorProducts)
    .set({ ...set, updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(connectorProducts.connectorId, connectorId),
        eq(connectorProducts.externalId, externalId),
      ),
    )
    .run();
}

async function productExists(d1: D1Database, id: string): Promise<boolean> {
  const r = await drizzle(d1)
    .select({ id: shopProducts.id })
    .from(shopProducts)
    .where(eq(shopProducts.id, id))
    .get();
  return Boolean(r);
}

async function applyItem(
  ctx: Ctx,
  item: ProductSyncItem,
): Promise<ProductSyncResult> {
  const { d1, connector, now } = ctx;
  const base = {
    tonbab_product_id: item.tonbab_product_id,
    revision: item.revision,
    ignored_fields: item.ignored_fields,
  };
  const row = await getRow(d1, connector.id, item.tonbab_product_id);
  if (row && item.revision < row.revision) {
    return {
      ...base,
      result: "skipped",
      reason: "stale_revision",
      product_id: row.productId,
    };
  }
  if (row && item.revision === row.revision && !row.lastErrorCode) {
    return { ...base, result: "unchanged", product_id: row.productId };
  }

  const snapshot = JSON.stringify(item);
  const fields = {
    revision: item.revision,
    snapshot,
    sellOnline: item.sell_online,
    sourceStatus: item.status,
    sourceDeletedAt:
      item.status === "deleted" ? (row?.sourceDeletedAt ?? now) : null,
    receivedAt: now,
    updatedAt: now,
  };
  if (row) {
    await patchRow(d1, connector.id, item.tonbab_product_id, fields);
  } else {
    await drizzle(d1)
      .insert(connectorProducts)
      .values({
        connectorId: connector.id,
        externalId: item.tonbab_product_id,
        createdAt: now,
        ...fields,
      })
      .run();
  }

  let productId = row?.productId ?? null;
  if (productId) {
    if (!(await productExists(d1, productId))) {
      await patchRow(d1, connector.id, item.tonbab_product_id, {
        khaopadDeletedAt: row?.khaopadDeletedAt ?? now,
        lastError: null,
        lastErrorCode: null,
      });
      return {
        ...base,
        result: "skipped",
        reason: "deleted_in_khaopad",
        product_id: productId,
      };
    }
    const applied = await applyToLinked(ctx, item, productId);
    return { ...base, result: "updated", product_id: productId, ...applied };
  }

  const match = await matchBySku(ctx, item);
  if (!match.ok) {
    await patchRow(d1, connector.id, item.tonbab_product_id, {
      lastError: match.message,
      lastErrorCode: match.code,
    });
    return {
      ...base,
      result: "error",
      code: match.code,
      message: match.message,
      product_id: null,
    };
  }
  if (match.productId) {
    productId = match.productId;
    await patchRow(d1, connector.id, item.tonbab_product_id, {
      productId,
      lastError: null,
      lastErrorCode: null,
    });
    const applied = await applyToLinked(ctx, item, productId);
    return { ...base, result: "linked", product_id: productId, ...applied };
  }
  await patchRow(d1, connector.id, item.tonbab_product_id, {
    lastError: null,
    lastErrorCode: null,
  });
  if (
    item.sell_online &&
    item.status === "active" &&
    ctx.settings.autoCreateDrafts &&
    !row?.khaopadDeletedAt
  ) {
    return { ...base, result: "queued", product_id: null };
  }
  return { ...base, result: "staged", product_id: null };
}

type Match =
  | { ok: true; productId: string | null }
  | { ok: false; code: "SKU_CONFLICT" | "SKU_TAKEN"; message: string };

async function matchBySku(ctx: Ctx, item: ProductSyncItem): Promise<Match> {
  const skus = item.variants.map((v) => v.sku);
  if (skus.length === 0) return { ok: true, productId: null };
  const db = drizzle(ctx.d1);
  const variants = await db
    .select({
      id: shopProductVariants.id,
      productId: shopProductVariants.productId,
      sku: shopProductVariants.sku,
    })
    .from(shopProductVariants)
    .where(inArray(shopProductVariants.sku, skus))
    .all();
  if (variants.length === 0) return { ok: true, productId: null };
  const links = await db
    .select()
    .from(connectorVariantLinks)
    .where(
      inArray(
        connectorVariantLinks.variantId,
        variants.map((v) => v.id),
      ),
    )
    .all();
  const own = new Set(item.variants.map((v) => v.tonbab_variant_id));
  const taken = links.find((l) => !own.has(l.externalVariantId));
  if (taken) {
    const sku = variants.find((v) => v.id === taken.variantId)?.sku;
    return {
      ok: false,
      code: "SKU_TAKEN",
      message: `SKU ${sku} is already linked to another Tonbab product.`,
    };
  }
  const products = [...new Set(variants.map((v) => v.productId))];
  if (products.length > 1) {
    return {
      ok: false,
      code: "SKU_CONFLICT",
      message: `SKUs ${variants.map((v) => v.sku).join(", ")} belong to different Khao Pad products.`,
    };
  }
  return { ok: true, productId: products[0] };
}

async function linkVariant(
  ctx: Ctx,
  externalProductId: string,
  externalVariantId: string,
  variantId: string,
): Promise<void> {
  await drizzle(ctx.d1)
    .insert(connectorVariantLinks)
    .values({
      connectorId: ctx.connector.id,
      externalVariantId,
      externalProductId,
      variantId,
      createdAt: ctx.now,
    })
    .onConflictDoUpdate({
      target: [
        connectorVariantLinks.connectorId,
        connectorVariantLinks.externalVariantId,
      ],
      set: { variantId, externalProductId, missingAt: null },
    })
    .run();
}

/** Apply the Tonbab-owned fields of `item` to a linked product. */
async function applyToLinked(
  ctx: Ctx,
  item: ProductSyncItem,
  productId: string,
): Promise<{ warnings: string[]; reason?: string }> {
  const { d1, connector, settings } = ctx;
  const db = drizzle(d1);
  const svc = new ShopService(d1);
  const product = await svc.getProduct(productId);
  if (!product) throw new Error(`Product ${productId} vanished.`);
  const row = (await getRow(d1, connector.id, item.tonbab_product_id))!;
  const variantIds = product.variants.map((v) => v.id);
  const [costs, links, sourcesRow, tax] = await Promise.all([
    variantIds.length
      ? db
          .select({
            variantId: shopInventoryItems.variantId,
            cost: shopInventoryItems.costSatang,
          })
          .from(shopInventoryItems)
          .where(inArray(shopInventoryItems.variantId, variantIds))
          .all()
      : Promise.resolve([]),
    variantIds.length
      ? db
          .select()
          .from(connectorVariantLinks)
          .where(inArray(connectorVariantLinks.variantId, variantIds))
          .all()
      : Promise.resolve([]),
    db
      .select({ n: sql<number>`count(*)` })
      .from(connectorProducts)
      .where(eq(connectorProducts.productId, productId))
      .get(),
    loadTaxSettings(d1),
  ]);
  const costBy = new Map(costs.map((c) => [c.variantId, c.cost]));
  const linkBy = new Map(links.map((l) => [l.variantId, l]));
  // Only this item's own links count as "linked" for the planner; other
  // sources' variants are matched by their own pushes.
  const current = {
    vendor: product.vendor,
    localizations: Object.fromEntries(
      Object.entries(product.localizations).map(([k, v]) => [
        k,
        { title: v.title, descriptionMarkdown: v.descriptionMarkdown ?? null },
      ]),
    ),
    variants: product.variants
      .filter((v) => {
        const l = linkBy.get(v.id);
        return !l || l.externalProductId === item.tonbab_product_id;
      })
      .map((v) => ({
        id: v.id,
        sku: v.sku,
        barcode: v.barcode,
        priceSatang: v.priceSatang,
        weightGrams: v.weightGrams,
        costSatang: costBy.get(v.id) ?? null,
        status: v.status,
        externalVariantId: linkBy.get(v.id)?.externalVariantId ?? null,
      })),
    // With tax off the stored price is simply what the buyer pays,
    // i.e. VAT-inclusive from Tonbab's point of view.
    pricesIncludeTax: !tax.enabled || tax.pricesIncludeTax,
    hiddenBySource: Boolean(row.hiddenBySourceAt),
  };
  const sources = Number(sourcesRow?.n ?? 1);
  const plan = planProductWrites({
    item,
    settings,
    titleSyncOverride: row.syncTitleDescription,
    sources,
    current,
  });
  const warnings = [...plan.warnings];
  let changed = false;

  if (plan.vendor !== undefined) {
    await svc.updateProduct(productId, { vendor: plan.vendor });
    changed = true;
  }
  for (const [locale, patch] of Object.entries(plan.localizations)) {
    const cur = current.localizations[locale];
    const title = patch.title ?? cur?.title;
    if (!title) continue;
    await svc.upsertLocalization(productId, locale, {
      title,
      descriptionMarkdown:
        "descriptionMarkdown" in patch
          ? patch.descriptionMarkdown
          : (cur?.descriptionMarkdown ?? null),
    });
    changed = true;
  }
  for (const u of plan.variantUpdates) {
    const fields: Parameters<ShopService["updateVariant"]>[1] = {};
    if (u.sku !== undefined) fields.sku = u.sku;
    if (u.barcode !== undefined) fields.barcode = u.barcode;
    if (u.priceSatang !== undefined) fields.priceSatang = u.priceSatang;
    if (u.weightGrams !== undefined) fields.weightGrams = u.weightGrams;
    try {
      if (Object.keys(fields).length) {
        await svc.updateVariant(u.variantId, fields);
        changed = true;
      }
      if (u.costSatang !== undefined) {
        await updateInventorySettings(d1, u.variantId, {
          costSatang: u.costSatang,
        });
      }
    } catch (err) {
      if (!(err instanceof ShopValidationError)) throw err;
      warnings.push(`variant_update_failed:${u.externalVariantId}`);
    }
    await linkVariant(
      ctx,
      item.tonbab_product_id,
      u.externalVariantId,
      u.variantId,
    );
  }

  if (plan.newVariants.length) {
    const added = await addVariantsFromSource(
      ctx,
      item,
      product,
      plan.newVariants,
    );
    if (!added) warnings.push("options_mismatch");
    else changed = true;
  }
  if (plan.missingVariantIds.length) {
    await db
      .update(connectorVariantLinks)
      .set({ missingAt: ctx.now })
      .where(
        and(
          inArray(connectorVariantLinks.variantId, plan.missingVariantIds),
          isNull(connectorVariantLinks.missingAt),
        ),
      )
      .run();
    warnings.push("variant_missing_in_tonbab");
  }

  let reason: string | undefined;
  if (plan.visibility === "hide") {
    if (product.status === "active") {
      await svc.updateProductStatus(productId, "draft");
      changed = true;
    }
    await patchRow(d1, connector.id, item.tonbab_product_id, {
      hiddenBySourceAt: ctx.now,
    });
    reason = "hidden_on_web";
    warnings.push("hidden_on_web");
  } else if (plan.visibility === "available_again") {
    await patchRow(d1, connector.id, item.tonbab_product_id, {
      hiddenBySourceAt: null,
    });
    warnings.push("available_again");
  }

  await patchRow(d1, connector.id, item.tonbab_product_id, {
    syncedAt: ctx.now,
    warnings: JSON.stringify(warnings),
    lastError: null,
    lastErrorCode: null,
  });
  if (changed) ctx.emit("product.updated", productId);
  return reason ? { warnings, reason } : { warnings };
}

/**
 * Add variants Tonbab has to a linked product. Only when the product's
 * option names match the source's (case-insensitive, same order);
 * otherwise nothing is added and the caller flags `options_mismatch`.
 */
async function addVariantsFromSource(
  ctx: Ctx,
  item: ProductSyncItem,
  product: NonNullable<Awaited<ReturnType<ShopService["getProduct"]>>>,
  newVariants: ProductSyncItem["variants"],
): Promise<boolean> {
  const opts = [...product.options].sort((a, b) => a.position - b.position);
  if (opts.length === 0 || opts.length !== item.options.length) return false;
  for (const [i, o] of opts.entries()) {
    if (o.name.trim().toLowerCase() !== item.options[i].name.toLowerCase()) {
      return false;
    }
  }
  const valueIds = opts.map(
    (o) => new Map(o.values.map((v) => [v.value.trim().toLowerCase(), v.id])),
  );
  for (const sv of newVariants) {
    const ids: string[] = [];
    for (const [k, val] of sv.option_values.entries()) {
      let id = valueIds[k].get(val.toLowerCase());
      if (!id) {
        id = (await addOptionValue(ctx.d1, product.id, opts[k].id, val)).id;
        valueIds[k].set(val.toLowerCase(), id);
      }
      ids.push(id);
    }
    try {
      const variantId = await addVariant(ctx.d1, product.id, {
        optionValueIds: ids,
        priceSatang: sv.price_satang ?? 0,
        sku: sv.sku,
        barcode: sv.barcode,
        weightGrams: sv.weight_grams,
        costSatang: sv.cost_satang,
      });
      await linkVariant(
        ctx,
        item.tonbab_product_id,
        sv.tonbab_variant_id,
        variantId,
      );
    } catch (err) {
      if (!(err instanceof ShopValidationError)) throw err;
      return false;
    }
  }
  return true;
}

// ─── Jobs ───────────────────────────────────────────────────

export type JobCtx = {
  env: App.Platform["env"];
  content: ContentProvider;
  connector: ConnectorRecord;
  log: (e: {
    direction: "inbound" | "outbound";
    action: string;
    result: "created" | "replayed" | "applied" | "skipped" | "error";
    externalId?: string | null;
    detail?: string | null;
  }) => Promise<void>;
};

/** `products.create`: make drafts for staged snapshots (≤ CREATE_CHUNK). */
export async function runCreateJob(
  job: JobCtx,
  payload: Record<string, unknown>,
): Promise<{ summary: Record<string, unknown> }> {
  const ids = Array.isArray(payload.items)
    ? payload.items.filter((x): x is string => typeof x === "string")
    : [];
  const manual = payload.manual === true;
  const settings = await loadProductSyncSettings(job.env.DB);
  const ctx = makeCtx(
    { env: job.env, content: job.content },
    job.connector,
    settings,
  );
  const summary = { created: 0, linked: 0, skipped: 0, errors: 0 };
  for (const externalId of ids) {
    try {
      const r = await createOne(ctx, externalId, manual);
      summary[r] += 1;
      await job.log({
        direction: "inbound",
        action: "product.create",
        result:
          r === "errors" ? "error" : r === "skipped" ? "skipped" : "created",
        externalId,
      });
    } catch (err) {
      summary.errors += 1;
      await patchRow(ctx.d1, job.connector.id, externalId, {
        lastError: (err as Error).message.slice(0, 300),
        lastErrorCode: "CREATE_FAILED",
      });
      await job.log({
        direction: "inbound",
        action: "product.create",
        result: "error",
        externalId,
        detail: (err as Error).message.slice(0, 300),
      });
    }
  }
  // Images are a separate job per product (queued by createOne), so one
  // slow CDN never holds up the drafts.
  return { summary };
}

async function createOne(
  ctx: Ctx,
  externalId: string,
  manual: boolean,
): Promise<"created" | "linked" | "skipped" | "errors"> {
  const row = await getRow(ctx.d1, ctx.connector.id, externalId);
  if (!row) return "skipped";
  if (row.productId && (await productExists(ctx.d1, row.productId))) {
    return "skipped";
  }
  if (row.khaopadDeletedAt && !manual) return "skipped";
  const v = validateProductSyncItem(JSON.parse(row.snapshot));
  if (!v.ok) return "errors";
  const item = v.item;
  if (!manual && (!item.sell_online || item.status !== "active"))
    return "skipped";

  // Someone may have created a matching product since the push.
  const match = await matchBySku(ctx, item);
  if (!match.ok) {
    await patchRow(ctx.d1, ctx.connector.id, externalId, {
      lastError: match.message,
      lastErrorCode: match.code,
    });
    return "errors";
  }
  if (match.productId) {
    await patchRow(ctx.d1, ctx.connector.id, externalId, {
      productId: match.productId,
      khaopadDeletedAt: null,
    });
    await applyToLinked(ctx, item, match.productId);
    return "linked";
  }

  const seed = seedFromSnapshot(item);
  const optionIds = item.options.map((o) => ({
    id: nanoid(),
    values: new Map(o.values.map((val) => [val, nanoid()])),
  }));
  const input: Parameters<ShopService["createProduct"]>[0] = {
    status: "draft",
    vendor: item.brand,
    localizations: seed.localizations,
    options: item.options.map((o, oi) => ({
      id: optionIds[oi].id,
      name: o.name,
      position: oi + 1,
      values: o.values.map((val, vi) => ({
        id: optionIds[oi].values.get(val),
        value: val,
        sortOrder: vi,
      })),
    })),
    variants: item.variants.map((sv, i) => ({
      sku: sv.sku,
      barcode: sv.barcode,
      status: sv.status,
      priceSatang: sv.price_satang ?? 0,
      weightGrams: sv.weight_grams,
      costSatang: sv.cost_satang,
      position: i + 1,
      optionValueIds: sv.option_values.map(
        (val, k) => optionIds[k].values.get(val) as string,
      ),
    })),
  };
  if (seed.warnings.includes("needs_english_title")) {
    input.slug =
      slugify(item.variants[0]?.sku ?? "") ||
      `product-${slugify(externalId).slice(0, 12) || nanoid(6).toLowerCase()}`;
  }
  const svc = new ShopService(ctx.d1);
  let productId: string;
  try {
    productId = await svc.createProduct(input);
  } catch (err) {
    if (!(err instanceof ShopValidationError) || err.field !== "slug")
      throw err;
    const baseSlug = input.slug ?? slugify(seed.localizations.en.title);
    input.slug = `${baseSlug || "product"}-${nanoid(5)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, "x")}`;
    productId = await svc.createProduct(input);
  }

  const created = await drizzle(ctx.d1)
    .select({ id: shopProductVariants.id, sku: shopProductVariants.sku })
    .from(shopProductVariants)
    .where(eq(shopProductVariants.productId, productId))
    .all();
  for (const sv of item.variants) {
    const vrow = created.find((c) => c.sku === sv.sku);
    if (vrow) await linkVariant(ctx, externalId, sv.tonbab_variant_id, vrow.id);
  }
  await patchRow(ctx.d1, ctx.connector.id, externalId, {
    productId,
    syncedAt: ctx.now,
    khaopadDeletedAt: null,
    warnings: JSON.stringify(seed.warnings),
    lastError: null,
    lastErrorCode: null,
  });
  if (item.images.length) {
    await enqueueJob(ctx.d1, {
      connectorId: ctx.connector.id,
      kind: IMAGES_JOB,
      payload: { product_id: productId, external_id: externalId },
      dedupeKey: `images:${productId}:${externalId}`,
    });
  }
  ctx.emit("product.created", productId);
  return "created";
}

/** `products.images`: copy a snapshot's images into the product's gallery once. */
export async function runImagesJob(
  job: JobCtx,
  payload: Record<string, unknown>,
  media: MediaUploader,
  opts: { fetchImpl?: typeof fetch } = {},
): Promise<{ summary: Record<string, unknown> }> {
  const productId = String(payload.product_id ?? "");
  const externalId = String(payload.external_id ?? "");
  const row = await getRow(job.env.DB, job.connector.id, externalId);
  if (!row || !productId || !(await productExists(job.env.DB, productId))) {
    return { summary: { skipped: true } };
  }
  const v = validateProductSyncItem(JSON.parse(row.snapshot));
  if (!v.ok) return { summary: { skipped: true } };
  const gallery = await listProductMedia(job.env.DB, productId);
  const have = new Set(gallery.map((g) => g.mediaId));
  const add: Array<{ mediaId: string; alt: string | null }> = [];
  const summary = { copied: 0, reused: 0, failed: 0 };
  for (const img of v.item.images) {
    const r = await copySourceImage(
      job.env.DB,
      job.connector.id,
      img,
      media,
      opts,
    );
    if (!r.ok) {
      summary.failed += 1;
      await job.log({
        direction: "inbound",
        action: "product.image",
        result: "error",
        externalId: img.id,
        detail: r.error,
      });
      continue;
    }
    summary[r.reused ? "reused" : "copied"] += 1;
    if (!have.has(r.mediaId)) {
      have.add(r.mediaId);
      add.push({ mediaId: r.mediaId, alt: img.alt });
    }
  }
  if (add.length) await addProductMedia(job.env.DB, productId, add);
  return { summary };
}

// ─── Admin helpers ──────────────────────────────────────────

export type StagedProduct = {
  externalId: string;
  name: string;
  nameTh: string | null;
  skus: string[];
  priceSatang: number | null;
  imageUrl: string | null;
  category: string | null;
  brand: string | null;
  sellOnline: boolean;
  status: string;
  variants: number;
  receivedAt: string;
  errorCode: string | null;
  error: string | null;
  deletedInKhaoPad: boolean;
};

/** Source products not on the site yet (the Import screen). */
export async function listStagedProducts(
  d1: D1Database,
  connectorId: string,
  opts: { q?: string } = {},
): Promise<StagedProduct[]> {
  const rows = await drizzle(d1)
    .select()
    .from(connectorProducts)
    .where(eq(connectorProducts.connectorId, connectorId))
    .orderBy(sql`${connectorProducts.receivedAt} DESC`)
    .limit(1000)
    .all();
  const linked = rows.filter((r) => r.productId);
  const existing = new Set<string>();
  for (let i = 0; i < linked.length; i += 90) {
    const chunk = linked.slice(i, i + 90).map((r) => r.productId as string);
    const found = await drizzle(d1)
      .select({ id: shopProducts.id })
      .from(shopProducts)
      .where(inArray(shopProducts.id, chunk))
      .all();
    for (const f of found) existing.add(f.id);
  }
  const q = opts.q?.trim().toLowerCase();
  const out: StagedProduct[] = [];
  for (const r of rows) {
    if (r.productId && existing.has(r.productId)) continue;
    if (r.sourceStatus === "deleted") continue;
    let item: ProductSyncItem;
    try {
      item = JSON.parse(r.snapshot) as ProductSyncItem;
    } catch {
      continue;
    }
    const name = item.name?.en ?? item.name?.th ?? r.externalId;
    const skus = (item.variants ?? []).map((v) => v.sku);
    if (
      q &&
      !name.toLowerCase().includes(q) &&
      !(item.name?.th ?? "").toLowerCase().includes(q) &&
      !skus.some((s) => s.toLowerCase().includes(q))
    ) {
      continue;
    }
    out.push({
      externalId: r.externalId,
      name,
      nameTh: item.name?.th ?? null,
      skus,
      priceSatang: item.variants?.[0]?.price_satang ?? null,
      imageUrl: item.images?.[0]?.url ?? null,
      category: item.category?.name?.th ?? item.category?.name?.en ?? null,
      brand: item.brand ?? null,
      sellOnline: r.sellOnline,
      status: r.sourceStatus,
      variants: item.variants?.length ?? 0,
      receivedAt: r.receivedAt,
      errorCode: r.lastErrorCode,
      error: r.lastError,
      deletedInKhaoPad: Boolean(r.khaopadDeletedAt),
    });
  }
  return out;
}

/** Queue drafts for the products an admin picked on the Import screen. */
export async function importStagedProducts(
  d1: D1Database,
  connectorId: string,
  externalIds: string[],
): Promise<string[]> {
  const unique = [...new Set(externalIds)].slice(0, 500);
  return enqueueCreation(d1, connectorId, unique, true);
}

export type ProductSyncInfo = {
  linked: boolean;
  sources: Array<{
    externalId: string;
    revision: number;
    syncedAt: string | null;
    sourceStatus: string;
    hiddenBySourceAt: string | null;
    sourceDeletedAt: string | null;
    warnings: string[];
  }>;
  titleSync: boolean;
  titleSyncOverride: boolean | null;
  lockedFields: SyncedField[];
  priceOwner: ProductSyncSettings["priceOwner"];
  lastSyncedAt: string | null;
  /** Khao Pad variant ids that have a Tonbab source. */
  linkedVariantIds: string[];
};

/** What the editor shows and locks for one product. */
export async function productSyncInfo(
  d1: D1Database,
  productId: string,
): Promise<ProductSyncInfo> {
  const settings = await loadProductSyncSettings(d1);
  const rows = await drizzle(d1)
    .select()
    .from(connectorProducts)
    .where(eq(connectorProducts.productId, productId))
    .all()
    .catch(() => [] as ConnectorProductRow[]);
  // Fields are locked only while sync is actually running: the paired
  // Tonbab connector has products.sync on, and the link belongs to it.
  // After sync is turned off or Tonbab is disconnected, the link rows
  // stay (history, "Synced from Tonbab" card) but Khao Pad owns every
  // field again, otherwise nothing could ever change a synced price.
  const tonbab = rows.length
    ? await getActiveConnectorByKind(d1, "tonbab").catch(() => null)
    : null;
  const live =
    tonbab && productSyncEnabled(tonbab)
      ? rows.filter((r) => r.connectorId === tonbab.id)
      : [];
  const variantLinks = live.length
    ? await drizzle(d1)
        .select({ variantId: connectorVariantLinks.variantId })
        .from(connectorVariantLinks)
        .where(
          and(
            eq(connectorVariantLinks.connectorId, tonbab!.id),
            inArray(
              connectorVariantLinks.externalProductId,
              live.map((r) => r.externalId),
            ),
          ),
        )
        .all()
    : [];
  const override = rows.length === 1 ? rows[0].syncTitleDescription : null;
  const titleSync = live.length === 1 && effectiveTitleSync(settings, override);
  const synced = rows.map((r) => r.syncedAt).filter(Boolean) as string[];
  return {
    linked: rows.length > 0,
    sources: rows.map((r) => ({
      externalId: r.externalId,
      revision: r.revision,
      syncedAt: r.syncedAt,
      sourceStatus: r.sourceStatus,
      hiddenBySourceAt: r.hiddenBySourceAt,
      sourceDeletedAt: r.sourceDeletedAt,
      warnings: safeJsonArray(r.warnings),
    })),
    titleSync,
    titleSyncOverride: override,
    lockedFields: live.length ? tonbabOwnedFields(settings, titleSync) : [],
    priceOwner: settings.priceOwner,
    lastSyncedAt: synced.sort().at(-1) ?? null,
    linkedVariantIds: variantLinks.map((l) => l.variantId),
  };
}

/** Per-product "keep title/description in sync" (null = store default). */
export async function setTitleSyncOverride(
  d1: D1Database,
  productId: string,
  value: boolean | null,
): Promise<void> {
  await drizzle(d1)
    .update(connectorProducts)
    .set({ syncTitleDescription: value, updatedAt: new Date().toISOString() })
    .where(eq(connectorProducts.productId, productId))
    .run();
}

/**
 * "Update from Tonbab": re-apply the latest snapshot(s) to a linked
 * product now. `content` also copies Tonbab's name/description once and
 * `images` queues an image copy: both are merchant-initiated pulls of
 * Khao Pad-owned fields, never automatic.
 */
export async function updateFromSource(
  deps: EngineDeps,
  connector: ConnectorRecord,
  productId: string,
  opts: { content?: boolean; images?: boolean } = {},
): Promise<{ applied: number; warnings: string[] }> {
  const settings = await loadProductSyncSettings(deps.env.DB);
  const ctx = makeCtx(deps, connector, settings);
  const rows = await drizzle(ctx.d1)
    .select()
    .from(connectorProducts)
    .where(
      and(
        eq(connectorProducts.connectorId, connector.id),
        eq(connectorProducts.productId, productId),
      ),
    )
    .all();
  const warnings: string[] = [];
  let applied = 0;
  for (const r of rows) {
    const v = validateProductSyncItem(JSON.parse(r.snapshot));
    if (!v.ok) continue;
    const res = await applyToLinked(ctx, v.item, productId);
    warnings.push(...res.warnings);
    applied += 1;
    if (opts.content && rows.length === 1) {
      const seed = seedFromSnapshot(v.item);
      const svc = new ShopService(ctx.d1);
      for (const [locale, loc] of Object.entries(seed.localizations)) {
        if (locale === "en" && seed.warnings.includes("needs_english_title")) {
          continue;
        }
        await svc.upsertLocalization(productId, locale, loc);
      }
    }
    if (opts.images && v.item.images.length) {
      await enqueueJob(ctx.d1, {
        connectorId: connector.id,
        kind: IMAGES_JOB,
        payload: { product_id: productId, external_id: r.externalId },
        dedupeKey: `images:${productId}:${r.externalId}`,
      });
    }
  }
  return { applied, warnings: [...new Set(warnings)] };
}

/**
 * Editor guard: drop edits to fields Tonbab owns for this product, so a
 * stale form can never overwrite them. Returns the names it dropped.
 */
export function stripLockedVariantFields<
  T extends {
    sku?: unknown;
    barcode?: unknown;
    priceSatang?: unknown;
    weightGrams?: unknown;
  },
>(fields: T, locked: SyncedField[]): { fields: T; dropped: string[] } {
  const out = { ...fields };
  const dropped: string[] = [];
  const map: Array<[SyncedField, keyof T]> = [
    ["sku", "sku"],
    ["barcode", "barcode"],
    ["price", "priceSatang"],
    ["weight", "weightGrams"],
  ];
  for (const [f, key] of map) {
    if (locked.includes(f) && key in out) {
      delete out[key];
      dropped.push(String(key));
    }
  }
  return { fields: out, dropped };
}

/** Source link per product id, for `GET /products` (`source`). */
export async function sourcesForProducts(
  d1: D1Database,
  productIds: string[],
): Promise<{
  byProduct: Map<string, ConnectorProductRow[]>;
  variantExternal: Map<string, string>;
  settings: ProductSyncSettings;
}> {
  const byProduct = new Map<string, ConnectorProductRow[]>();
  const variantExternal = new Map<string, string>();
  const settings = await loadProductSyncSettings(d1);
  if (productIds.length === 0) return { byProduct, variantExternal, settings };
  try {
    for (let i = 0; i < productIds.length; i += 90) {
      const chunk = productIds.slice(i, i + 90);
      const rows = await drizzle(d1)
        .select()
        .from(connectorProducts)
        .where(inArray(connectorProducts.productId, chunk))
        .all();
      for (const r of rows) {
        const list = byProduct.get(r.productId as string) ?? [];
        list.push(r);
        byProduct.set(r.productId as string, list);
      }
      const links = await drizzle(d1)
        .select({
          variantId: connectorVariantLinks.variantId,
          external: connectorVariantLinks.externalVariantId,
          productId: shopProductVariants.productId,
        })
        .from(connectorVariantLinks)
        .innerJoin(
          shopProductVariants,
          eq(shopProductVariants.id, connectorVariantLinks.variantId),
        )
        .where(inArray(shopProductVariants.productId, chunk))
        .all();
      for (const l of links) variantExternal.set(l.variantId, l.external);
    }
  } catch {
    // Tables missing (migration not applied yet): no sources.
  }
  return { byProduct, variantExternal, settings };
}

function safeJsonArray(raw: string): string[] {
  try {
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}
