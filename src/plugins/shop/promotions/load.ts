/**
 * Promotions engine I/O: load candidates (v1 and v2 rows) and their
 * usage counts, and the per-line facts the engine matches on. Everything
 * the pure engine needs comes from here; nothing here decides money.
 *
 * Queries are grouped (one per kind of fact), so a cart with no
 * automatic promotions and no typed code costs one indexed query.
 */
import { normalizePhone } from "$lib/shop/phone";
import type {
  ShopDiscountCode,
  ShopDiscountRedeemCode,
} from "../schema-discount";
import { normalizeV1 } from "./normalize";
import type {
  Candidate,
  CombinesWith,
  DiscountClass,
  DiscountRejectReason,
  EngineCustomer,
  GiftReward,
  PromotionConditions,
  PromotionEligibility,
  PromotionType,
  PromotionV2,
  PromotionValue,
  RedeemCodeRef,
  ShippingRule,
  TargetSet,
} from "./types";

/** Most codes one cart may carry (contract §6 `MAX_CODES`). */
export const MAX_CART_CODES = 3;

type Row = Record<string, unknown>;

async function all<T = Row>(
  d1: D1Database,
  sql: string,
  binds: unknown[],
): Promise<T[]> {
  const r = await d1
    .prepare(sql)
    .bind(...binds)
    .all<T>();
  return r.results ?? [];
}

const qs = (n: number) => Array.from({ length: n }, () => "?").join(", ");

function parse<T>(json: unknown): T | null {
  if (typeof json !== "string" || !json) return null;
  try {
    return JSON.parse(json) as T;
  } catch {
    return null;
  }
}

/** Raw discount row (snake_case, straight from SQL). */
type DiscountRow = {
  id: string;
  code: string;
  method: "code" | "automatic";
  kind: ShopDiscountCode["kind"];
  value_satang: number | null;
  value_percent: number | null;
  max_redemptions: number | null;
  max_per_customer: number | null;
  min_order_satang: number | null;
  starts_at: string | null;
  ends_at: string | null;
  active: number;
  created_at: string;
  engine_version: number;
  title: string | null;
  title_localizations_json: string | null;
  type: string | null;
  discount_class: string | null;
  value_json: string | null;
  targets_json: string | null;
  conditions_json: string | null;
  rewards_json: string | null;
  eligibility_json: string | null;
  combines_with_json: string | null;
  uses_per_order_limit: number | null;
  priority: number;
  redemption_scope: string;
  paused_locally: number;
  shipping_json: string | null;
};

const DISCOUNT_COLUMNS = `id, code, method, kind, value_satang, value_percent,
  max_redemptions, max_per_customer, min_order_satang, starts_at, ends_at,
  active, created_at, engine_version, title, title_localizations_json, type, discount_class, value_json,
  targets_json, conditions_json, rewards_json, eligibility_json,
  combines_with_json, uses_per_order_limit, priority, redemption_scope,
  paused_locally, shipping_json`;

// ── Contract JSON → engine shape ────────────────────────────

/** `title_localizations` → `{ th?, en? }` (other locales ignored). */
function localizedTitles(
  raw: string | null,
): { th?: string; en?: string } | undefined {
  if (!raw) return undefined;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const out: { th?: string; en?: string } = {};
    if (typeof o.th === "string" && o.th.trim()) out.th = o.th.trim();
    if (typeof o.en === "string" && o.en.trim()) out.en = o.en.trim();
    return out.th || out.en ? out : undefined;
  } catch {
    return undefined;
  }
}

type WireValue = {
  kind: "percent" | "fixed";
  percent?: number | null;
  fixed_satang?: number | null;
  applies_on_each_item?: boolean;
  max_discount_satang?: number | null;
};
type WireTargets = {
  scope: TargetSet["scope"];
  product_skus?: string[];
  variant_skus?: string[];
  collection_refs?: string[];
  exclude_variant_skus?: string[];
  exclude_on_sale?: boolean;
};

function value(v: WireValue | null | undefined): PromotionValue | null {
  if (!v) return null;
  return {
    kind: v.kind,
    percent: v.percent ?? null,
    fixedSatang: v.fixed_satang ?? null,
    maxDiscountSatang: v.max_discount_satang ?? null,
    appliesOnEachItem: Boolean(v.applies_on_each_item),
  };
}

/** SKU / slug lookups the v2 rows need, resolved in bulk. */
type Lookups = {
  productIdsBySku: Map<string, string>;
  collectionIdsByRef: Map<string, string>;
  gifts: Map<
    string,
    { variantId: string; price: number; available: number | null }
  >;
};

function targets(
  t: WireTargets | null | undefined,
  l: Lookups,
): TargetSet | null {
  if (!t) return null;
  const productIds = (t.product_skus ?? [])
    .map((s) => l.productIdsBySku.get(s))
    .filter((x): x is string => Boolean(x));
  const collectionIds = (t.collection_refs ?? [])
    .map((r) => l.collectionIdsByRef.get(r))
    .filter((x): x is string => Boolean(x));
  return {
    scope: t.scope,
    productIds,
    variantIds: [],
    variantSkus: t.variant_skus ?? [],
    collectionIds,
    excludeVariantIds: [],
    excludeVariantSkus: t.exclude_variant_skus ?? [],
    excludeOnSale: Boolean(t.exclude_on_sale),
  };
}

function normalizeV2(row: DiscountRow, l: Lookups): PromotionV2 {
  const cond = parse<{
    min_quantity?: number | null;
    buys?: {
      items: WireTargets;
      quantity?: number | null;
      amount_satang?: number | null;
    } | null;
    tiers?:
      | {
          min_subtotal_satang?: number | null;
          min_quantity?: number | null;
          value: WireValue;
        }[]
      | null;
  }>(row.conditions_json);
  const rewards = parse<Row>(row.rewards_json);
  const elig = parse<{
    customers: PromotionEligibility["customers"];
    emails?: string[];
    phones?: string[];
    segment?: string | null;
    signed_in_only?: boolean;
  }>(row.eligibility_json);
  const ship = parse<{
    max_shipping_satang?: number | null;
    destinations?: { countries?: string[]; postcodes?: string[] } | null;
  }>(row.shipping_json);
  const type = row.type as PromotionType;

  const conditions: PromotionConditions | null = cond
    ? {
        minQuantity: cond.min_quantity ?? null,
        buys: cond.buys
          ? {
              items: targets(cond.buys.items, l)!,
              quantity: cond.buys.quantity ?? null,
              amountSatang: cond.buys.amount_satang ?? null,
            }
          : null,
        tiers: cond.tiers
          ? cond.tiers.map((t) => ({
              minSubtotalSatang: t.min_subtotal_satang ?? null,
              minQuantity: t.min_quantity ?? null,
              value: value(t.value)!,
            }))
          : null,
      }
    : null;

  let gift: GiftReward | null = null;
  let bxgy: PromotionV2["bxgy"] = null;
  if ((type === "gift_with_purchase" || type === "free_gift") && rewards) {
    const sku = String(rewards.gift_variant_sku ?? "");
    const qty = Number(rewards.quantity ?? 1);
    const g = l.gifts.get(sku);
    gift = {
      variantId: g?.variantId ?? null,
      quantity: qty,
      unitPriceSatang: g?.price ?? 0,
      inStock: g ? g.available == null || g.available >= qty : false,
      whenOutOfStock: rewards.when_out_of_stock === "block" ? "block" : "skip",
    };
  }
  if (type === "buy_x_get_y" && rewards) {
    bxgy = {
      items: targets(rewards.items as WireTargets, l)!,
      quantity: Number(rewards.quantity ?? 1),
      percent: Number(rewards.percent ?? 100),
    };
  }
  const shipping: ShippingRule | null = ship
    ? {
        maxShippingSatang: ship.max_shipping_satang ?? null,
        countries: ship.destinations?.countries ?? [],
        postcodes: ship.destinations?.postcodes ?? [],
      }
    : null;

  return {
    id: row.id,
    engineVersion: 2,
    type,
    class: (row.discount_class ?? "order") as DiscountClass,
    method: row.method,
    code: row.code,
    value: value(parse<WireValue>(row.value_json)),
    minSubtotalSatang: row.min_order_satang ?? null,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    active: Boolean(row.active),
    maxRedemptions: row.max_redemptions,
    maxPerCustomer: row.max_per_customer,
    combinesWith: parse<CombinesWith>(row.combines_with_json),
    priority: row.priority ?? 0,
    createdAt: row.created_at,
    title: row.title,
    titles: localizedTitles(row.title_localizations_json),
    pausedLocally: Boolean(row.paused_locally),
    targets: targets(parse<WireTargets>(row.targets_json), l),
    conditions,
    bxgy,
    gift,
    eligibility: elig
      ? {
          customers: elig.customers,
          emails: (elig.emails ?? []).map((e) => e.toLowerCase()),
          phones: elig.phones ?? [],
          segment: elig.segment ?? null,
          signedInOnly: Boolean(elig.signed_in_only),
        }
      : null,
    shipping,
    usesPerOrderLimit: row.uses_per_order_limit,
    redemptionScope: row.redemption_scope === "global" ? "global" : "local",
  };
}

function normalizeRow(row: DiscountRow, l: Lookups): PromotionV2 {
  if (row.engine_version === 2) return normalizeV2(row, l);
  return normalizeV1({
    id: row.id,
    code: row.code,
    method: row.method,
    kind: row.kind,
    valueSatang: row.value_satang,
    valuePercent: row.value_percent,
    maxRedemptions: row.max_redemptions,
    maxPerCustomer: row.max_per_customer,
    minOrderSatang: row.min_order_satang,
    startsAt: row.starts_at,
    endsAt: row.ends_at,
    active: Boolean(row.active),
    createdAt: row.created_at,
  });
}

async function resolveLookups(
  d1: D1Database,
  rows: DiscountRow[],
): Promise<Lookups> {
  const productSkus = new Set<string>();
  const refs = new Set<string>();
  const giftSkus = new Set<string>();
  const walk = (t: WireTargets | null | undefined) => {
    if (!t) return;
    for (const s of t.product_skus ?? []) productSkus.add(s);
    for (const r of t.collection_refs ?? []) refs.add(r);
  };
  for (const r of rows) {
    if (r.engine_version !== 2) continue;
    walk(parse<WireTargets>(r.targets_json));
    const c = parse<{ buys?: { items: WireTargets } }>(r.conditions_json);
    walk(c?.buys?.items);
    const rw = parse<Row>(r.rewards_json);
    if (rw?.items) walk(rw.items as WireTargets);
    if (rw?.gift_variant_sku) giftSkus.add(String(rw.gift_variant_sku));
  }
  const l: Lookups = {
    productIdsBySku: new Map(),
    collectionIdsByRef: new Map(),
    gifts: new Map(),
  };
  if (productSkus.size) {
    const list = [...productSkus];
    for (const r of await all<{ sku: string; product_id: string }>(
      d1,
      `SELECT sku, product_id FROM shop_product_variants WHERE sku IN (${qs(list.length)})`,
      list,
    ))
      l.productIdsBySku.set(r.sku, r.product_id);
  }
  if (refs.size) {
    const list = [...refs];
    for (const r of await all<{ id: string; slug: string }>(
      d1,
      `SELECT id, slug FROM shop_collections
       WHERE status = 'active' AND (slug IN (${qs(list.length)}) OR id IN (${qs(list.length)}))`,
      [...list, ...list],
    )) {
      l.collectionIdsByRef.set(r.slug, r.id);
      l.collectionIdsByRef.set(r.id, r.id);
    }
  }
  if (giftSkus.size) {
    const list = [...giftSkus];
    for (const r of await all<{
      sku: string;
      id: string;
      price_satang: number;
      tracked: number | null;
      oversell: number | null;
      available: number | null;
    }>(
      d1,
      `SELECT v.sku, v.id, v.price_satang, ii.tracked AS tracked,
              ii.continue_selling_when_out_of_stock AS oversell,
              (SELECT COALESCE(SUM(il.on_hand - il.reserved), 0)
                 FROM shop_inventory_levels il WHERE il.item_id = ii.id) AS available
       FROM shop_product_variants v
       JOIN shop_products p ON p.id = v.product_id AND p.status = 'active'
       LEFT JOIN shop_inventory_items ii ON ii.variant_id = v.id
       WHERE v.status = 'active' AND v.sku IN (${qs(list.length)})`,
      list,
    )) {
      const untracked = r.tracked == null || !r.tracked || Boolean(r.oversell);
      l.gifts.set(r.sku, {
        variantId: r.id,
        price: r.price_satang,
        available: untracked ? null : Number(r.available ?? 0),
      });
    }
  }
  return l;
}

// ── Usage counts ────────────────────────────────────────────

async function usageCounts(
  d1: D1Database,
  discountIds: string[],
  redeemCodeIds: string[],
  customer: EngineCustomer,
): Promise<{
  total: Map<string, number>;
  perCustomer: Map<string, number> | null;
  perCode: Map<string, number>;
}> {
  const total = new Map<string, number>();
  const perCode = new Map<string, number>();
  let perCustomer: Map<string, number> | null = null;
  if (discountIds.length) {
    for (const r of await all<{ discount_id: string; n: number }>(
      d1,
      `SELECT discount_id, COUNT(*) AS n FROM shop_discount_redemptions
       WHERE discount_id IN (${qs(discountIds.length)}) GROUP BY discount_id`,
      discountIds,
    ))
      total.set(r.discount_id, r.n);
    const ident = customer.userId
      ? { col: "user_id", v: customer.userId }
      : customer.email
        ? { col: "user_email", v: customer.email.toLowerCase() }
        : customer.phone
          ? { col: "customer_phone", v: customer.phone }
          : null;
    if (ident) {
      perCustomer = new Map();
      for (const r of await all<{ discount_id: string; n: number }>(
        d1,
        `SELECT discount_id, COUNT(*) AS n FROM shop_discount_redemptions
         WHERE discount_id IN (${qs(discountIds.length)}) AND ${ident.col} = ?
         GROUP BY discount_id`,
        [...discountIds, ident.v],
      ))
        perCustomer.set(r.discount_id, r.n);
    }
  }
  if (redeemCodeIds.length) {
    for (const r of await all<{ redeem_code_id: string; n: number }>(
      d1,
      `SELECT redeem_code_id, COUNT(*) AS n FROM shop_discount_redemptions
       WHERE redeem_code_id IN (${qs(redeemCodeIds.length)}) GROUP BY redeem_code_id`,
      redeemCodeIds,
    ))
      perCode.set(r.redeem_code_id, r.n);
  }
  return { total, perCustomer, perCode };
}

/** Paid orders by this customer so far (first-order offers). */
export async function paidOrderCount(
  d1: D1Database,
  customer: EngineCustomer,
): Promise<number | null> {
  if (!customer.userId && !customer.email) return null;
  const row = await d1
    .prepare(
      `SELECT COUNT(*) AS n FROM shop_orders
       WHERE financial_status IN ('paid', 'partially_refunded', 'refunded')
         AND (${customer.userId ? "user_id = ?1 OR " : ""}lower(email) = ?2)`,
    )
    .bind(customer.userId ?? null, (customer.email ?? "").toLowerCase())
    .first<{ n: number }>();
  return row?.n ?? 0;
}

// ── Public ──────────────────────────────────────────────────

export type CodeProblem = {
  code: string;
  reason: DiscountRejectReason | "MAX_CODES";
};

export type LoadedCandidates = {
  candidates: Candidate[];
  /** Typed codes that match nothing (or are over the limit). */
  problems: CodeProblem[];
};

/**
 * Every active automatic promotion plus the promotions of the typed
 * codes (looked up in shop_discount_redeem_codes only: a sentinel code
 * can never be typed). Codes are upper-cased; duplicates collapse.
 */
export async function loadCandidates(
  d1: D1Database,
  input: { codes: string[]; customer: EngineCustomer },
): Promise<LoadedCandidates> {
  const problems: CodeProblem[] = [];
  const codes = [
    ...new Set(input.codes.map((c) => c.trim().toUpperCase()).filter(Boolean)),
  ];
  for (const extra of codes.slice(MAX_CART_CODES))
    problems.push({ code: extra, reason: "MAX_CODES" });
  const typed = codes.slice(0, MAX_CART_CODES);

  const autos = await all<DiscountRow>(
    d1,
    `SELECT ${DISCOUNT_COLUMNS} FROM shop_discount_codes
     WHERE method = 'automatic' AND active = 1`,
    [],
  );
  let redeem: (ShopDiscountRedeemCode & Row)[] = [];
  if (typed.length) {
    redeem = await all(
      d1,
      `SELECT id, discount_id AS discountId, code, status, max_uses AS maxUses,
              expires_at AS expiresAt, customer_id AS customerId,
              customer_email AS customerEmail, customer_phone AS customerPhone
       FROM shop_discount_redeem_codes WHERE code IN (${qs(typed.length)})`,
      typed,
    );
  }
  const codeDiscountIds = [...new Set(redeem.map((r) => r.discountId))];
  const codeRows = codeDiscountIds.length
    ? await all<DiscountRow>(
        d1,
        `SELECT ${DISCOUNT_COLUMNS} FROM shop_discount_codes WHERE id IN (${qs(codeDiscountIds.length)})`,
        codeDiscountIds,
      )
    : [];
  const rowsById = new Map(
    [...autos, ...codeRows].map((r) => [r.id, r] as const),
  );
  const lookups = await resolveLookups(d1, [...rowsById.values()]);
  const promos = new Map(
    [...rowsById.values()].map(
      (r) => [r.id, normalizeRow(r, lookups)] as const,
    ),
  );

  const usage = await usageCounts(
    d1,
    [...promos.keys()],
    redeem.map((r) => r.id),
    input.customer,
  );
  const usageOf = (discountId: string, rcId: string | null) => ({
    total: usage.total.get(discountId) ?? 0,
    perCustomer: usage.perCustomer
      ? (usage.perCustomer.get(discountId) ?? 0)
      : null,
    perCode: rcId ? (usage.perCode.get(rcId) ?? 0) : null,
  });

  const candidates: Candidate[] = [];
  for (const row of autos) {
    candidates.push({
      promotion: promos.get(row.id)!,
      usage: usageOf(row.id, null),
    });
  }
  // One candidate per promotion: several codes of one promotion (a
  // customer holding RCA and RCB from the same batch) must not stack the
  // promotion with itself. The first code typed wins.
  const seen = new Set<string>(autos.map((r) => r.id));
  for (const code of typed) {
    const rc = redeem.find((r) => r.code === code);
    const promotion = rc ? promos.get(rc.discountId) : undefined;
    if (!rc || !promotion) {
      problems.push({ code, reason: "NOT_FOUND" });
      continue;
    }
    if (seen.has(promotion.id)) {
      problems.push({ code, reason: "NOT_COMBINABLE" });
      continue;
    }
    seen.add(promotion.id);
    const ref: RedeemCodeRef = {
      id: rc.id,
      code: rc.code,
      status: rc.status as RedeemCodeRef["status"],
      maxUses: rc.maxUses ?? null,
      expiresAt: rc.expiresAt ?? null,
      customerId: rc.customerId ?? null,
      customerEmail: rc.customerEmail
        ? String(rc.customerEmail).toLowerCase()
        : null,
      customerPhone: normalizePhone(rc.customerPhone) ?? null,
    };
    candidates.push({
      promotion,
      redeemCode: ref,
      usage: usageOf(promotion.id, rc.id),
    });
  }
  return { candidates, problems };
}

/** Per variant: product, SKU and manual collections (engine line facts). */
export async function loadLineFacts(
  d1: D1Database,
  variantIds: string[],
): Promise<
  Map<
    string,
    {
      productId: string;
      sku: string | null;
      collectionIds: string[];
      onSale: boolean;
    }
  >
> {
  const out = new Map<
    string,
    {
      productId: string;
      sku: string | null;
      collectionIds: string[];
      onSale: boolean;
    }
  >();
  const ids = [...new Set(variantIds)];
  if (!ids.length) return out;
  for (const r of await all<{
    id: string;
    product_id: string;
    sku: string | null;
    price_satang: number;
    compare_at_satang: number | null;
  }>(
    d1,
    `SELECT id, product_id, sku, price_satang, compare_at_satang
     FROM shop_product_variants WHERE id IN (${qs(ids.length)})`,
    ids,
  ))
    out.set(r.id, {
      productId: r.product_id,
      sku: r.sku,
      collectionIds: [],
      onSale:
        r.compare_at_satang != null && r.compare_at_satang > r.price_satang,
    });
  const productIds = [...new Set([...out.values()].map((v) => v.productId))];
  if (productIds.length) {
    const cols = await all<{ product_id: string; collection_id: string }>(
      d1,
      `SELECT cp.product_id, cp.collection_id FROM shop_collection_products cp
       JOIN shop_collections c ON c.id = cp.collection_id AND c.status = 'active'
       WHERE cp.product_id IN (${qs(productIds.length)})`,
      productIds,
    );
    for (const v of out.values())
      v.collectionIds = cols
        .filter((c) => c.product_id === v.productId)
        .map((c) => c.collection_id);
  }
  return out;
}
