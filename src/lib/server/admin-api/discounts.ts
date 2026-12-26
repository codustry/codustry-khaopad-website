/**
 * Admin API v1: promotions and codes (Promotions v2).
 *
 * The wire shapes, rules and fixtures are in
 * `contracts/connectors/promotions.md`; the validators in
 * `$lib/server/connectors/promotions-contract.ts`. This module stores a
 * pushed promotion on the existing promotion row (`shop_discount_codes`,
 * `engine_version = 2`, the neutral JSON shapes kept as sent), its codes
 * in `shop_discount_redeem_codes`, and serves them back.
 *
 * - A promotion is keyed by `(source, external_id)`. `source` is
 *   `connector:<id>` for a connector's key and `api_key:<id>` for any
 *   other key, so two systems can never overwrite each other's rows.
 * - An upsert is applied only when its `version` is greater than the
 *   stored one; otherwise `applied: false, reason: "stale_version"`.
 * - Every promotion row carries a sentinel `code` (AUTO-/SET-). The codes
 *   a shopper types, shared or personal, are redeem codes.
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
  isNull,
  lt,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { nanoid } from "nanoid";
import { scopeAllows } from "$lib/api-scopes";
import type { ApiKeyRecord } from "$lib/server/content/types";
import { getConnectorByApiKey } from "$lib/server/connectors/service";
import {
  classForType,
  validateCodeAddRequest,
  validateCodeDisableRequest,
  validatePromotionStatusRequest,
  validatePromotionUpsert,
  type CodeAddRequest,
  type CodeAddResult,
  type CodeDisableRequest,
  type CodeDisableResult,
  type CodeSet,
  type ContractWarning,
  type PromotionStatus,
  type PromotionUpsert,
  type PromotionType,
} from "$lib/server/connectors/promotions-contract";
import { addRedeemCodes } from "$plugins/shop/discount-service";
import {
  shopDiscountCodes,
  shopDiscountRedeemCodes,
  shopDiscountRedemptionFeed,
  type ShopDiscountCode,
} from "$plugins/shop/schema-discount";
import { shopOrders } from "$plugins/shop/schema-cart";
import {
  shopCollectionLocalizations,
  shopCollectionProducts,
  shopCollections,
} from "$plugins/shop/schema";
import { AdminApiError } from "./errors";
import {
  cursorWhere,
  pageFromRows,
  parseListParams,
  type Page,
} from "./pagination";

const EXTERNAL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,199}$/;

type Json = Record<string, unknown>;

function parseJson<T>(raw: string | null | undefined): T | null {
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

/** Where rows written with this key live: `connector:<id>` or `api_key:<id>`. */
export async function sourceForKey(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
): Promise<string> {
  const connector = await getConnectorByApiKey(d1, key.id).catch(() => null);
  return connector ? `connector:${connector.id}` : `api_key:${key.id}`;
}

function checkExternalId(externalId: string): string {
  if (!EXTERNAL_ID_RE.test(externalId)) {
    throw new AdminApiError(
      400,
      "invalid_request",
      "external_id must be 1-200 characters of A-Z, a-z, 0-9, _ . : -",
      { param: "external_id" },
    );
  }
  return externalId;
}

function invalid(errors: string[]): never {
  throw new AdminApiError(400, "invalid_request", errors[0] ?? "Invalid body", {
    errors,
  });
}

/** The promotion's lifecycle status, derived for v1 rows. */
export function promotionStatus(row: ShopDiscountCode): PromotionStatus {
  if (row.archivedAt) return "archived";
  const s = row.status as PromotionStatus | null;
  if (s) return s;
  return row.active ? "active" : "paused";
}

const iso = (v: string | null | undefined) =>
  v ? new Date(v).toISOString() : null;

/** Contract timestamps: second precision, `Z`. */
function wireTime(v: string | null | undefined): string | null {
  if (!v) return null;
  return new Date(v).toISOString().replace(/\.\d{3}Z$/, "Z");
}

// ─── Upsert ────────────────────────────────────────────────

/**
 * A v1-compatible `kind` for the NOT NULL column. Cosmetic for v2 rows:
 * the v1 code path never applies an engine_version 2 row.
 */
function legacyKind(body: PromotionUpsert): {
  kind: ShopDiscountCode["kind"];
  valueSatang: number | null;
  valuePercent: number | null;
} {
  if (body.type === "free_shipping")
    return { kind: "free_shipping", valueSatang: 0, valuePercent: null };
  if (body.value?.kind === "fixed")
    return {
      kind: "fixed_satang",
      valueSatang: body.value.fixed_satang ?? 0,
      valuePercent: null,
    };
  return {
    kind: "percent",
    valueSatang: null,
    valuePercent: body.value?.percent ?? 0,
  };
}

type Feature = { feature: string; path: string; [k: string]: unknown };

async function variantIdBySku(
  d1: D1Database,
  sku: string,
): Promise<string | null> {
  const row = await d1
    .prepare(
      `SELECT id FROM shop_product_variants WHERE sku = ?1 AND status = 'active'`,
    )
    .bind(sku)
    .first<{ id: string }>();
  return row?.id ?? null;
}

async function unknownSkus(d1: D1Database, skus: string[]): Promise<string[]> {
  const unique = [...new Set(skus)];
  if (unique.length === 0) return [];
  const found = new Set<string>();
  for (let i = 0; i < unique.length; i += 90) {
    const chunk = unique.slice(i, i + 90);
    const rows = await d1
      .prepare(
        `SELECT sku FROM shop_product_variants WHERE sku IN (${chunk
          .map((_, j) => `?${j + 1}`)
          .join(",")})`,
      )
      .bind(...chunk)
      .all<{ sku: string }>();
    for (const r of rows.results ?? []) found.add(r.sku);
  }
  return unique.filter((s) => !found.has(s));
}

async function unknownCollections(
  d1: D1Database,
  refs: string[],
): Promise<string[]> {
  const out: string[] = [];
  for (const ref of [...new Set(refs)]) {
    const row = await d1
      .prepare(`SELECT id FROM shop_collections WHERE id = ?1 OR slug = ?1`)
      .bind(ref)
      .first<{ id: string }>();
    if (!row) out.push(ref);
  }
  return out;
}

type TargetsLike = {
  product_skus?: string[];
  variant_skus?: string[];
  collection_refs?: string[];
  exclude_variant_skus?: string[];
} | null;

function targetSkus(t: TargetsLike): string[] {
  if (!t) return [];
  return [
    ...(t.product_skus ?? []),
    ...(t.variant_skus ?? []),
    ...(t.exclude_variant_skus ?? []),
  ];
}

/**
 * What this site can't run (422, nothing written) and what it runs with
 * a caveat (warnings, still applied).
 */
async function checkFeatures(
  d1: D1Database,
  body: PromotionUpsert,
): Promise<{ unsupported: Feature[]; warnings: ContractWarning[] }> {
  const unsupported: Feature[] = [];
  const warnings: ContractWarning[] = [];
  const rewards = body.rewards as Json | null | undefined;
  if (
    (body.type === "gift_with_purchase" || body.type === "free_gift") &&
    rewards &&
    typeof rewards.gift_variant_sku === "string"
  ) {
    if (!(await variantIdBySku(d1, rewards.gift_variant_sku))) {
      unsupported.push({
        feature: "gift_variant_not_found",
        path: "rewards.gift_variant_sku",
        sku: rewards.gift_variant_sku,
      });
    }
  }
  const segment = body.eligibility?.segment ?? null;
  if (
    body.eligibility?.customers === "segment" &&
    segment !== "first_order" &&
    segment !== "members"
  ) {
    unsupported.push({
      feature: "segment_not_supported",
      path: "eligibility.segment",
      segment,
    });
  }
  // Targets are matched by SKU at checkout, so a SKU this site doesn't
  // sell yet is not an error: it starts matching once the product exists.
  const targetSets: TargetsLike[] = [
    body.targets ?? null,
    (body.conditions?.buys?.items as TargetsLike) ?? null,
    body.type === "buy_x_get_y"
      ? ((rewards?.items as TargetsLike) ?? null)
      : null,
  ];
  const skus = targetSets.flatMap(targetSkus);
  const missingSkus = await unknownSkus(d1, skus);
  if (missingSkus.length > 0) {
    warnings.push({
      code: "sku_not_found",
      message: "Some SKUs are not in this site's catalogue yet.",
      details: { skus: missingSkus },
    });
  }
  const refs = targetSets.flatMap((t) => t?.collection_refs ?? []);
  const missingCollections = await unknownCollections(d1, refs);
  if (missingCollections.length > 0) {
    warnings.push({
      code: "collection_not_found",
      message: "Some collections are not on this site.",
      details: { collection_refs: missingCollections },
    });
  }
  if ((body.eligibility?.customer_refs ?? []).length > 0) {
    warnings.push({
      code: "customer_refs_ignored",
      message:
        "This site matches customers by email and phone; customer_refs are kept but not used.",
    });
  }
  if (body.caps?.budget_satang != null) {
    warnings.push({
      code: "budget_not_enforced",
      message:
        "budget_satang is stored for reports; the connector enforces it.",
    });
  }
  return { unsupported, warnings };
}

function sentinel(method: "code" | "automatic"): string {
  return `${method === "automatic" ? "AUTO" : "SET"}-${nanoid(10).toUpperCase()}`;
}

export type UpsertResult = { status: number; body: Json };

/** PUT /discounts/by-external/{external_id} */
export async function upsertPromotion(
  d1: D1Database,
  /** An API key (its source is derived), or an explicit source: the
   *  admin's own promotions use `{ source: "admin" }`. */
  key: Pick<ApiKeyRecord, "id"> | { source: string },
  externalIdRaw: string,
  rawBody: unknown,
  now: Date = new Date(),
): Promise<UpsertResult> {
  const externalId = checkExternalId(externalIdRaw);
  const v = validatePromotionUpsert(rawBody);
  if (!v.ok) invalid(v.errors);
  const body = rawBody as PromotionUpsert;
  const source = "source" in key ? key.source : await sourceForKey(d1, key);
  const db = drizzle(d1);
  const existing = await db
    .select()
    .from(shopDiscountCodes)
    .where(
      and(
        eq(shopDiscountCodes.source, source),
        eq(shopDiscountCodes.externalId, externalId),
      ),
    )
    .get();

  if (existing && (existing.externalVersion ?? 0) >= body.version) {
    return {
      status: 200,
      body: {
        id: existing.id,
        external_id: externalId,
        version: existing.externalVersion ?? 0,
        applied: false,
        reason: "stale_version",
        status: promotionStatus(existing),
        warnings: [],
      },
    };
  }

  const { unsupported, warnings } = await checkFeatures(d1, body);
  if (unsupported.length > 0) {
    throw new AdminApiError(
      422,
      "unsupported_feature",
      "This site can't run part of this promotion.",
      { features: unsupported },
    );
  }

  const nowIso = now.toISOString();
  const id = existing?.id ?? `dsc_${nanoid(12)}`;
  const code =
    existing && existing.method === body.method
      ? existing.code
      : sentinel(body.method);
  const codeSet = (body.code_set ?? null) as CodeSet | null;
  const sharedCode =
    codeSet?.kind === "shared"
      ? codeSet.shared_code.trim().toUpperCase()
      : null;

  // A shared code must be free (or already this promotion's) before
  // anything is written.
  if (sharedCode) {
    const holder = await d1
      .prepare(
        `SELECT discount_id FROM shop_discount_redeem_codes WHERE code = ?1`,
      )
      .bind(sharedCode)
      .first<{ discount_id: string }>();
    const promoHolder = await d1
      .prepare(`SELECT id FROM shop_discount_codes WHERE code = ?1`)
      .bind(sharedCode)
      .first<{ id: string }>();
    if (
      (holder && holder.discount_id !== id) ||
      (promoHolder && promoHolder.id !== id)
    ) {
      throw new AdminApiError(
        409,
        "conflict",
        "code_set.shared_code is already used by another promotion on this site.",
        { field: "code_set.shared_code", reason: "code_taken" },
      );
    }
  }

  const status = body.status;
  const legacy = legacyKind(body);
  const relativeDays =
    codeSet?.kind === "unique" && codeSet.unique?.expiry?.mode === "relative"
      ? codeSet.unique.expiry.days_from_issue
      : null;
  const shipping =
    body.type === "free_shipping"
      ? {
          max_shipping_satang: body.max_shipping_satang ?? null,
          destinations: body.destinations ?? null,
        }
      : null;
  const values = {
    code,
    method: body.method,
    kind: legacy.kind,
    valueSatang: legacy.valueSatang,
    valuePercent: legacy.valuePercent,
    maxRedemptions: body.caps?.total_uses ?? null,
    maxPerCustomer: body.caps?.per_customer ?? null,
    minOrderSatang: body.conditions?.min_subtotal_satang ?? null,
    startsAt: iso(body.starts_at),
    endsAt: iso(body.ends_at),
    active: status === "active",
    description: body.title,
    updatedAt: nowIso,
    engineVersion: 2,
    title: body.title,
    titleLocalizationsJson: body.title_localizations
      ? JSON.stringify(body.title_localizations)
      : null,
    type: body.type,
    discountClass: body.class ?? classForType(body.type, body.targets != null),
    valueJson: body.value ? JSON.stringify(body.value) : null,
    targetsJson: body.targets ? JSON.stringify(body.targets) : null,
    conditionsJson: body.conditions ? JSON.stringify(body.conditions) : null,
    rewardsJson: body.rewards ? JSON.stringify(body.rewards) : null,
    eligibilityJson: body.eligibility ? JSON.stringify(body.eligibility) : null,
    combinesWithJson: body.combines_with
      ? JSON.stringify(body.combines_with)
      : null,
    usesPerOrderLimit: body.uses_per_order_limit ?? null,
    priority: body.priority ?? 0,
    campaignId: body.campaign_id ?? null,
    codeSetKind: body.method === "code" ? (codeSet?.kind ?? null) : null,
    codeExpiryDays: relativeDays,
    redemptionScope: body.redemption_scope === "global" ? "global" : "local",
    offlinePolicy: body.offline_policy ?? "accept",
    externalVersion: body.version,
    archivedAt: status === "archived" ? (existing?.archivedAt ?? nowIso) : null,
    status,
    shippingJson: shipping ? JSON.stringify(shipping) : null,
    budgetSatang: body.caps?.budget_satang ?? null,
    codeSetJson: codeSet ? JSON.stringify(codeSet) : null,
  };

  const stale = (version: number): UpsertResult => ({
    status: 200,
    body: {
      id,
      external_id: externalId,
      version,
      applied: false,
      reason: "stale_version",
      status: existing ? promotionStatus(existing) : status,
      warnings: [],
    },
  });

  if (existing) {
    // Conditional on the version we read: two concurrent PUTs can't both
    // apply, and an older one can't overwrite a newer one.
    const res = await db
      .update(shopDiscountCodes)
      .set(values)
      .where(
        and(
          eq(shopDiscountCodes.id, id),
          or(
            isNull(shopDiscountCodes.externalVersion),
            lt(shopDiscountCodes.externalVersion, body.version),
          ),
        ),
      )
      .run();
    if ((res.meta?.changes ?? 0) === 0) {
      const now = await db
        .select({ v: shopDiscountCodes.externalVersion })
        .from(shopDiscountCodes)
        .where(eq(shopDiscountCodes.id, id))
        .get();
      return stale(now?.v ?? body.version);
    }
  } else {
    try {
      await db
        .insert(shopDiscountCodes)
        .values({
          id,
          ...values,
          source,
          externalId,
          pausedLocally: false,
          createdAt: nowIso,
        })
        .run();
    } catch (e) {
      // drizzle wraps the driver error ("Failed query: …", cause: UNIQUE …).
      const err = e as { message?: unknown; cause?: { message?: unknown } };
      const text = `${String(err?.message ?? e)} ${String(err?.cause?.message ?? "")}`;
      if (!/UNIQUE/i.test(text)) throw e;
      // A concurrent PUT created it first. Tonbab retries with the same
      // body; the retry is an update (or a stale no-op).
      throw new AdminApiError(
        409,
        "conflict",
        "This promotion is being created by another request; retry.",
        { param: "external_id" },
      );
    }
  }

  // Not a shared code any more (unique codes, or automatic): the old
  // shared code must stop working.
  if (!sharedCode) {
    await d1
      .prepare(
        `UPDATE shop_discount_redeem_codes
         SET status = 'disabled', disabled_reason = 'replaced', updated_at = ?2
         WHERE discount_id = ?1 AND batch_id = 'shared' AND status = 'active'`,
      )
      .bind(id, nowIso)
      .run();
  }

  // Shared code: exactly one live shared redeem code, the one sent.
  if (sharedCode) {
    const current = await d1
      .prepare(
        `SELECT id, code, status FROM shop_discount_redeem_codes
         WHERE discount_id = ?1 AND external_ref IS NULL AND batch_id = 'shared'`,
      )
      .bind(id)
      .all<{ id: string; code: string; status: string }>();
    const rows = current.results ?? [];
    for (const r of rows) {
      if (r.code !== sharedCode && r.status === "active") {
        await d1
          .prepare(
            `UPDATE shop_discount_redeem_codes
             SET status = 'disabled', disabled_reason = 'replaced', updated_at = ?2
             WHERE id = ?1`,
          )
          .bind(r.id, nowIso)
          .run();
      }
    }
    const same = rows.find((r) => r.code === sharedCode);
    if (same) {
      if (same.status !== "active") {
        await d1
          .prepare(
            `UPDATE shop_discount_redeem_codes
             SET status = 'active', disabled_reason = NULL, updated_at = ?2
             WHERE id = ?1`,
          )
          .bind(same.id, nowIso)
          .run();
      }
    } else {
      await d1
        .prepare(
          `INSERT INTO shop_discount_redeem_codes
             (id, discount_id, code, max_uses, status, batch_id, issued_at, created_at, updated_at)
           VALUES (?1, ?2, ?3, NULL, 'active', 'shared', ?4, ?4, ?4)`,
        )
        .bind(`rc_${nanoid()}`, id, sharedCode, nowIso)
        .run();
    }
  }

  return {
    status: 200,
    body: {
      id,
      external_id: externalId,
      version: body.version,
      applied: true,
      status,
      warnings,
    },
  };
}

// ─── Read ──────────────────────────────────────────────────

async function countsFor(
  d1: D1Database,
  ids: string[],
): Promise<Map<string, { reserved: number; redeemed: number; codes: number }>> {
  const out = new Map<
    string,
    { reserved: number; redeemed: number; codes: number }
  >();
  for (const id of ids) out.set(id, { reserved: 0, redeemed: 0, codes: 0 });
  if (ids.length === 0) return out;
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const ph = chunk.map((_, j) => `?${j + 1}`).join(",");
    const uses = await d1
      .prepare(
        `SELECT discount_id, status, COUNT(*) AS n FROM shop_discount_redemptions
         WHERE discount_id IN (${ph}) GROUP BY discount_id, status`,
      )
      .bind(...chunk)
      .all<{ discount_id: string; status: string; n: number }>();
    for (const r of uses.results ?? []) {
      const c = out.get(r.discount_id)!;
      if (r.status === "reserved") c.reserved = Number(r.n);
      else c.redeemed = Number(r.n);
    }
    const codes = await d1
      .prepare(
        `SELECT discount_id, COUNT(*) AS n FROM shop_discount_redeem_codes
         WHERE discount_id IN (${ph}) GROUP BY discount_id`,
      )
      .bind(...chunk)
      .all<{ discount_id: string; n: number }>();
    for (const r of codes.results ?? [])
      out.get(r.discount_id)!.codes = Number(r.n);
  }
  return out;
}

const V1_TYPE: Record<string, PromotionType> = {
  percent: "amount_off_order",
  fixed_satang: "amount_off_order",
  free_shipping: "free_shipping",
};

/** The neutral promotion shape of a row (v2 as stored; v1 translated). */
export function promotionShape(row: ShopDiscountCode): Json {
  if (row.engineVersion === 2) {
    const type = row.type as PromotionType;
    const shipping = parseJson<Json>(row.shippingJson);
    const base: Json = {
      title: row.title ?? row.description ?? row.code,
      title_localizations: parseJson(row.titleLocalizationsJson) ?? undefined,
      status: promotionStatus(row),
      type,
      class: row.discountClass ?? classForType(type),
      method: row.method,
      value: parseJson(row.valueJson),
      targets: parseJson(row.targetsJson),
      conditions: parseJson(row.conditionsJson),
      rewards: parseJson(row.rewardsJson),
      ...(type === "free_shipping"
        ? {
            max_shipping_satang: shipping?.max_shipping_satang ?? null,
            destinations: shipping?.destinations ?? null,
          }
        : {}),
      eligibility: parseJson(row.eligibilityJson),
      combines_with: parseJson(row.combinesWithJson),
      uses_per_order_limit: row.usesPerOrderLimit ?? null,
      starts_at: wireTime(row.startsAt),
      ends_at: wireTime(row.endsAt),
      caps: {
        total_uses: row.maxRedemptions ?? null,
        per_customer: row.maxPerCustomer ?? null,
        budget_satang: row.budgetSatang ?? null,
      },
      redemption_scope:
        row.redemptionScope === "global" ? "global" : "per_channel",
      offline_policy: row.offlinePolicy === "reject" ? "reject" : "accept",
      campaign_id: row.campaignId ?? null,
      priority: row.priority ?? 0,
      code_set: parseJson(row.codeSetJson),
    };
    if (base.title_localizations === undefined) delete base.title_localizations;
    return base;
  }
  // v1: fixed or percent off the order, or free shipping; one code.
  const type = V1_TYPE[row.kind] ?? "amount_off_order";
  return {
    title: row.description ?? row.code,
    status: promotionStatus(row),
    type,
    class: classForType(type),
    method: row.method,
    value:
      row.kind === "free_shipping"
        ? null
        : row.kind === "percent"
          ? {
              kind: "percent",
              percent: row.valuePercent ?? 0,
              fixed_satang: null,
              applies_on_each_item: false,
              max_discount_satang: null,
            }
          : {
              kind: "fixed",
              percent: null,
              fixed_satang: row.valueSatang ?? 0,
              applies_on_each_item: false,
              max_discount_satang: null,
            },
    targets: null,
    conditions: {
      min_subtotal_satang: row.minOrderSatang ?? null,
      min_quantity: null,
      buys: null,
      tiers: null,
    },
    rewards: null,
    ...(type === "free_shipping"
      ? { max_shipping_satang: null, destinations: null }
      : {}),
    eligibility: null,
    combines_with: null,
    uses_per_order_limit: null,
    starts_at: wireTime(row.startsAt),
    ends_at: wireTime(row.endsAt),
    caps: {
      total_uses: row.maxRedemptions ?? null,
      per_customer: row.maxPerCustomer ?? null,
      budget_satang: null,
    },
    redemption_scope: "per_channel",
    offline_policy: "accept",
    campaign_id: null,
    priority: 0,
    code_set:
      row.method === "code"
        ? row.codeSetKind === "unique"
          ? { kind: "unique" }
          : { kind: "shared", shared_code: row.code }
        : null,
  };
}

function serializeDiscount(
  row: ShopDiscountCode,
  counts: { reserved: number; redeemed: number; codes: number },
): Json {
  return {
    id: row.id,
    external_id: row.externalId ?? null,
    version: row.externalId ? (row.externalVersion ?? null) : null,
    source: row.source,
    ...promotionShape(row),
    paused_locally: Boolean(row.pausedLocally),
    counts,
    created_at: wireTime(row.createdAt),
    updated_at: wireTime(row.updatedAt),
  };
}

const STATUS_FILTER = new Set([
  "draft",
  "active",
  "paused",
  "ended",
  "archived",
]);

/** GET /discounts */
export async function listDiscounts(
  d1: D1Database,
  url: URL,
): Promise<Page<unknown>> {
  const params = parseListParams(url);
  const db = drizzle(d1);
  const where: (SQL | undefined)[] = [];
  if (params.updatedSince)
    where.push(gte(shopDiscountCodes.updatedAt, params.updatedSince));
  const source = url.searchParams.get("source");
  if (source) where.push(eq(shopDiscountCodes.source, source));
  const status = url.searchParams.get("status");
  if (status) {
    if (!STATUS_FILTER.has(status)) {
      throw new AdminApiError(
        400,
        "invalid_request",
        "status must be one of draft | active | paused | ended | archived.",
        { param: "status" },
      );
    }
    where.push(
      status === "archived"
        ? sql`${shopDiscountCodes.archivedAt} IS NOT NULL`
        : and(
            sql`${shopDiscountCodes.archivedAt} IS NULL`,
            sql`COALESCE(${shopDiscountCodes.status}, CASE WHEN ${shopDiscountCodes.active} THEN 'active' ELSE 'paused' END) = ${status}`,
          ),
    );
  }
  where.push(
    cursorWhere(params, shopDiscountCodes.updatedAt, shopDiscountCodes.id, {
      gt,
      lt,
      eq,
      and,
      or,
    }),
  );
  const ascending = params.order === "asc";
  const conds = where.filter((w): w is SQL => !!w);
  const rows = await db
    .select()
    .from(shopDiscountCodes)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(
      ascending
        ? asc(shopDiscountCodes.updatedAt)
        : desc(shopDiscountCodes.updatedAt),
      ascending ? asc(shopDiscountCodes.id) : desc(shopDiscountCodes.id),
    )
    .limit(params.limit + 1)
    .all();
  const page = pageFromRows(rows, params, (r) => ({ u: r.updatedAt, i: r.id }));
  const counts = await countsFor(
    d1,
    page.rows.map((r) => r.id),
  );
  return {
    data: page.rows.map((r) => serializeDiscount(r, counts.get(r.id)!)),
    has_more: page.has_more,
    next_cursor: page.next_cursor,
  };
}

async function rowById(d1: D1Database, id: string) {
  return (
    (await drizzle(d1)
      .select()
      .from(shopDiscountCodes)
      .where(eq(shopDiscountCodes.id, id))
      .get()) ?? null
  );
}

async function rowByExternal(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
) {
  const source = await sourceForKey(d1, key);
  return (
    (await drizzle(d1)
      .select()
      .from(shopDiscountCodes)
      .where(
        and(
          eq(shopDiscountCodes.source, source),
          eq(shopDiscountCodes.externalId, checkExternalId(externalId)),
        ),
      )
      .get()) ?? null
  );
}

function notFound(): never {
  throw new AdminApiError(404, "not_found", "Promotion not found.");
}

/** GET /discounts/{id} */
export async function getDiscount(d1: D1Database, id: string): Promise<Json> {
  const row = await rowById(d1, id);
  if (!row) notFound();
  const counts = await countsFor(d1, [row.id]);
  return serializeDiscount(row, counts.get(row.id)!);
}

/** GET /discounts/by-external/{external_id} (this key's promotions only) */
export async function getDiscountByExternal(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
): Promise<Json> {
  const row = await rowByExternal(d1, key, externalId);
  if (!row) notFound();
  const counts = await countsFor(d1, [row.id]);
  return serializeDiscount(row, counts.get(row.id)!);
}

// ─── Codes ─────────────────────────────────────────────────

async function writableByExternal(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
) {
  const row = await rowByExternal(d1, key, externalId);
  if (!row) notFound();
  return row;
}

/** POST /discounts/by-external/{external_id}/codes */
export async function addCodes(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
  rawBody: unknown,
  now: Date = new Date(),
): Promise<{ results: CodeAddResult[] }> {
  const v = validateCodeAddRequest(rawBody);
  if (!v.ok) invalid(v.errors);
  const body = rawBody as CodeAddRequest;
  const row = await writableByExternal(d1, key, externalId);
  if (row.method !== "code") {
    throw new AdminApiError(
      409,
      "conflict",
      "An automatic promotion has no codes.",
    );
  }
  const codeSet = parseJson<CodeSet>(row.codeSetJson);
  const unique = codeSet?.kind === "unique" ? codeSet.unique : undefined;
  const expiry = unique?.expiry;
  const defaultExpiry =
    expiry?.mode === "relative"
      ? new Date(
          now.getTime() + expiry.days_from_issue * 86_400_000,
        ).toISOString()
      : expiry?.mode === "absolute"
        ? new Date(expiry.at).toISOString()
        : null;
  const results = await addRedeemCodes(
    d1,
    row.id,
    body.codes.map((c) => ({
      code: c.code,
      // Omitted = the code set's default; an explicit null = unlimited.
      maxUses:
        c.max_uses === undefined
          ? (unique?.max_uses_per_code ?? null)
          : c.max_uses,
      expiresAt: c.expires_at === undefined ? defaultExpiry : c.expires_at,
      customerEmail: c.customer_email ?? null,
      customerPhone: c.customer_phone ?? null,
      externalRef: c.external_ref,
      batchId: null,
    })),
    { codeRule: "contract" },
  );
  if (results.some((r) => r.result === "created")) {
    await d1
      .prepare(`UPDATE shop_discount_codes SET updated_at = ?2 WHERE id = ?1`)
      .bind(row.id, now.toISOString())
      .run();
  }
  return {
    results: results.map((r, i) => {
      const external_ref = body.codes[i].external_ref;
      if (r.result === "created" || r.result === "exists") {
        return { external_ref, code: r.code, result: r.result, id: r.id! };
      }
      return {
        external_ref,
        code: r.code,
        result: r.result,
        error:
          r.result === "code_taken"
            ? {
                code: "code_taken",
                message: "Another code already uses this text.",
              }
            : { code: "invalid", message: r.error ?? "Invalid code." },
      };
    }),
  };
}

/** POST /discounts/by-external/{external_id}/codes/disable */
export async function disableCodes(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
  rawBody: unknown,
  now: Date = new Date(),
): Promise<{ results: CodeDisableResult[] }> {
  const v = validateCodeDisableRequest(rawBody);
  if (!v.ok) invalid(v.errors);
  const body = rawBody as CodeDisableRequest;
  const row = await writableByExternal(d1, key, externalId);
  const nowIso = now.toISOString();
  const results: CodeDisableResult[] = [];
  let changed = false;
  for (const item of body.codes) {
    const rc = item.external_ref
      ? await d1
          .prepare(
            `SELECT id, code, status, external_ref FROM shop_discount_redeem_codes
             WHERE discount_id = ?1 AND external_ref = ?2`,
          )
          .bind(row.id, item.external_ref)
          .first<{
            id: string;
            code: string;
            status: string;
            external_ref: string | null;
          }>()
      : await d1
          .prepare(
            `SELECT id, code, status, external_ref FROM shop_discount_redeem_codes
             WHERE discount_id = ?1 AND code = ?2`,
          )
          .bind(row.id, (item.code ?? "").trim().toUpperCase())
          .first<{
            id: string;
            code: string;
            status: string;
            external_ref: string | null;
          }>();
    if (!rc) {
      results.push({
        external_ref: item.external_ref ?? null,
        code: item.code ? item.code.trim().toUpperCase() : null,
        result: "not_found",
      });
      continue;
    }
    if (rc.status !== "active") {
      results.push({
        external_ref: rc.external_ref,
        code: rc.code,
        result: "already_disabled",
      });
      continue;
    }
    await d1
      .prepare(
        `UPDATE shop_discount_redeem_codes
         SET status = 'disabled', disabled_reason = ?2, updated_at = ?3
         WHERE id = ?1`,
      )
      .bind(rc.id, item.reason, nowIso)
      .run();
    changed = true;
    // A use reserved by an unpaid order stays: it finishes normally.
    const held = await d1
      .prepare(
        `SELECT o.order_number FROM shop_discount_redemptions r
         JOIN shop_orders o ON o.id = r.order_id
         WHERE r.redeem_code_id = ?1 AND r.status = 'reserved'
         LIMIT 1`,
      )
      .bind(rc.id)
      .first<{ order_number: string }>();
    results.push(
      held
        ? {
            external_ref: rc.external_ref,
            code: rc.code,
            result: "held_by_order",
            order_number: held.order_number,
          }
        : { external_ref: rc.external_ref, code: rc.code, result: "disabled" },
    );
  }
  if (changed) {
    await d1
      .prepare(`UPDATE shop_discount_codes SET updated_at = ?2 WHERE id = ?1`)
      .bind(row.id, nowIso)
      .run();
  }
  return { results };
}

/** POST /discounts/by-external/{external_id}/status */
export async function setPromotionStatus(
  d1: D1Database,
  key: Pick<ApiKeyRecord, "id">,
  externalId: string,
  rawBody: unknown,
  now: Date = new Date(),
): Promise<Json> {
  const v = validatePromotionStatusRequest(rawBody);
  if (!v.ok) invalid(v.errors);
  const status = (rawBody as { status: "active" | "paused" | "archived" })
    .status;
  const row = await writableByExternal(d1, key, externalId);
  const nowIso = now.toISOString();
  await drizzle(d1)
    .update(shopDiscountCodes)
    .set({
      status,
      active: status === "active",
      archivedAt: status === "archived" ? (row.archivedAt ?? nowIso) : null,
      updatedAt: nowIso,
    })
    .where(eq(shopDiscountCodes.id, row.id))
    .run();
  return {
    id: row.id,
    external_id: row.externalId,
    status,
    paused_locally: Boolean(row.pausedLocally),
    updated_at: wireTime(nowIso),
  };
}

// ─── Usage and the redemption feed ─────────────────────────

/** GET /discounts/{id}/usage */
export async function discountUsage(
  d1: D1Database,
  id: string,
  now: Date = new Date(),
): Promise<Json> {
  const row = await rowById(d1, id);
  if (!row) notFound();
  const nowIso = now.toISOString();
  const since30 = new Date(now.getTime() - 30 * 86_400_000).toISOString();
  const live = await d1
    .prepare(
      `SELECT
         SUM(CASE WHEN status = 'reserved' THEN 1 ELSE 0 END) AS reserved,
         SUM(CASE WHEN status = 'redeemed' THEN 1 ELSE 0 END) AS redeemed,
         SUM(CASE WHEN status = 'redeemed' THEN amount_satang ELSE 0 END) AS amount,
         COUNT(DISTINCT order_id) AS orders
       FROM shop_discount_redemptions WHERE discount_id = ?1`,
    )
    .bind(row.id)
    .first<{
      reserved: number | null;
      redeemed: number | null;
      amount: number | null;
      orders: number | null;
    }>();
  const released = await d1
    .prepare(
      `SELECT COUNT(*) AS n FROM shop_discount_redemption_feed
       WHERE discount_id = ?1 AND status = 'released' AND updated_at >= ?2`,
    )
    .bind(row.id, since30)
    .first<{ n: number }>();
  const codes = await d1
    .prepare(
      `SELECT
         SUM(CASE WHEN used THEN 1 ELSE 0 END) AS used,
         SUM(CASE WHEN NOT used AND status <> 'active' THEN 1 ELSE 0 END) AS disabled,
         SUM(CASE WHEN NOT used AND status = 'active' AND expires_at IS NOT NULL
                   AND expires_at <= ?2 THEN 1 ELSE 0 END) AS expired,
         SUM(CASE WHEN NOT used AND status = 'active'
                   AND (expires_at IS NULL OR expires_at > ?2) THEN 1 ELSE 0 END) AS active
       FROM (
         SELECT rc.status, rc.expires_at,
           (rc.max_uses IS NOT NULL AND (SELECT COUNT(*) FROM shop_discount_redemptions r
              WHERE r.redeem_code_id = rc.id AND r.status = 'redeemed') >= rc.max_uses) AS used
         FROM shop_discount_redeem_codes rc WHERE rc.discount_id = ?1
       )`,
    )
    .bind(row.id, nowIso)
    .first<Record<string, number | null>>();
  return {
    discount_id: row.id,
    external_id: row.externalId ?? null,
    reserved: Number(live?.reserved ?? 0),
    redeemed: Number(live?.redeemed ?? 0),
    released_30d: Number(released?.n ?? 0),
    discount_satang: Number(live?.amount ?? 0),
    orders: Number(live?.orders ?? 0),
    by_code_status: {
      active: Number(codes?.active ?? 0),
      used: Number(codes?.used ?? 0),
      disabled: Number(codes?.disabled ?? 0),
      expired: Number(codes?.expired ?? 0),
    },
    as_of: wireTime(nowIso),
  };
}

/** GET /discount-redemptions */
export async function listRedemptions(
  d1: D1Database,
  url: URL,
  key: Pick<ApiKeyRecord, "scopes">,
): Promise<Page<unknown>> {
  const params = parseListParams(url);
  const db = drizzle(d1);
  const where: (SQL | undefined)[] = [];
  if (params.updatedSince)
    where.push(gte(shopDiscountRedemptionFeed.updatedAt, params.updatedSince));
  where.push(
    cursorWhere(
      params,
      shopDiscountRedemptionFeed.updatedAt,
      shopDiscountRedemptionFeed.id,
      { gt, lt, eq, and, or },
    ),
  );
  const ascending = params.order === "asc";
  const conds = where.filter((w): w is SQL => !!w);
  const rows = await db
    .select()
    .from(shopDiscountRedemptionFeed)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(
      ascending
        ? asc(shopDiscountRedemptionFeed.updatedAt)
        : desc(shopDiscountRedemptionFeed.updatedAt),
      ascending
        ? asc(shopDiscountRedemptionFeed.id)
        : desc(shopDiscountRedemptionFeed.id),
    )
    .limit(params.limit + 1)
    .all();
  const page = pageFromRows(rows, params, (r) => ({ u: r.updatedAt, i: r.id }));
  const kept = page.rows;
  const discountIds = [...new Set(kept.map((r) => r.discountId))];
  const codeIds = [
    ...new Set(kept.map((r) => r.redeemCodeId).filter((x): x is string => !!x)),
  ];
  const orderIds = [...new Set(kept.map((r) => r.orderId))];
  const promos = discountIds.length
    ? await db
        .select({
          id: shopDiscountCodes.id,
          externalId: shopDiscountCodes.externalId,
        })
        .from(shopDiscountCodes)
        .where(inArray(shopDiscountCodes.id, discountIds))
        .all()
    : [];
  const codes = codeIds.length
    ? await db
        .select({
          id: shopDiscountRedeemCodes.id,
          code: shopDiscountRedeemCodes.code,
          externalRef: shopDiscountRedeemCodes.externalRef,
        })
        .from(shopDiscountRedeemCodes)
        .where(inArray(shopDiscountRedeemCodes.id, codeIds))
        .all()
    : [];
  const orders = orderIds.length
    ? await db
        .select({
          id: shopOrders.id,
          orderNumber: shopOrders.orderNumber,
          channel: shopOrders.channel,
          email: shopOrders.email,
          shippingAddressJson: shopOrders.shippingAddressJson,
        })
        .from(shopOrders)
        .where(inArray(shopOrders.id, orderIds))
        .all()
    : [];
  const promoById = new Map(promos.map((p) => [p.id, p]));
  const codeById = new Map(codes.map((c) => [c.id, c]));
  const orderById = new Map(orders.map((o) => [o.id, o]));
  const withCustomer = scopeAllows(key.scopes, "customers:read");
  return {
    data: kept.map((r) => {
      const code = r.redeemCodeId ? codeById.get(r.redeemCodeId) : undefined;
      const order = orderById.get(r.orderId);
      const phone =
        parseJson<{ phone?: string | null }>(order?.shippingAddressJson)
          ?.phone ?? null;
      return {
        id: r.id,
        discount_id: r.discountId,
        discount_external_id: promoById.get(r.discountId)?.externalId ?? null,
        code: code?.code ?? null,
        code_external_ref: code?.externalRef ?? null,
        order_id: r.orderId,
        order_number: order?.orderNumber ?? "",
        status: r.status,
        amount_satang: r.status === "released" ? 0 : r.amountSatang,
        customer: withCustomer
          ? { email: order?.email ?? null, phone: phone || null }
          : null,
        channel: order?.channel ?? "online_store",
        central_status: r.centralStatus ?? null,
        updated_at: wireTime(r.updatedAt),
      };
    }),
    has_more: page.has_more,
    next_cursor: page.next_cursor,
  };
}

// ─── Collections (products:read) ───────────────────────────

/** GET /collections: what a connector can target by `collection_refs`. */
export async function listCollections(
  d1: D1Database,
  url: URL,
): Promise<Page<unknown>> {
  const params = parseListParams(url);
  const db = drizzle(d1);
  const where: (SQL | undefined)[] = [
    sql`${shopCollections.status} <> 'archived'`,
  ];
  if (params.updatedSince)
    where.push(gte(shopCollections.updatedAt, params.updatedSince));
  where.push(
    cursorWhere(params, shopCollections.updatedAt, shopCollections.id, {
      gt,
      lt,
      eq,
      and,
      or,
    }),
  );
  const ascending = params.order === "asc";
  const conds = where.filter((w): w is SQL => !!w);
  const rows = await db
    .select()
    .from(shopCollections)
    .where(and(...conds))
    .orderBy(
      ascending
        ? asc(shopCollections.updatedAt)
        : desc(shopCollections.updatedAt),
      ascending ? asc(shopCollections.id) : desc(shopCollections.id),
    )
    .limit(params.limit + 1)
    .all();
  const page = pageFromRows(rows, params, (r) => ({ u: r.updatedAt, i: r.id }));
  const ids = page.rows.map((r) => r.id);
  const titles = ids.length
    ? await db
        .select()
        .from(shopCollectionLocalizations)
        .where(inArray(shopCollectionLocalizations.collectionId, ids))
        .all()
    : [];
  const members = ids.length
    ? await db
        .select()
        .from(shopCollectionProducts)
        .where(inArray(shopCollectionProducts.collectionId, ids))
        .orderBy(asc(shopCollectionProducts.position))
        .all()
    : [];
  return {
    data: page.rows.map((c) => {
      const locs = titles.filter((t) => t.collectionId === c.id);
      const title =
        locs.find((t) => t.locale === "en")?.title ?? locs[0]?.title ?? c.slug;
      return {
        id: c.id,
        slug: c.slug,
        title,
        title_localizations: Object.fromEntries(
          locs.map((t) => [t.locale, t.title]),
        ),
        status: c.status,
        product_ids: members
          .filter((m) => m.collectionId === c.id)
          .map((m) => m.productId),
        updated_at: wireTime(c.updatedAt),
      };
    }),
    has_more: page.has_more,
    next_cursor: page.next_cursor,
  };
}
