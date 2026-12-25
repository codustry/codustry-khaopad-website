/**
 * Promotions v2: connector contract types and shape validators.
 *
 * These are the wire shapes a connector (for example a back-office or
 * POS system) uses to push promotions and personal codes into Khao Pad,
 * and the shapes Khao Pad sends back (usage, redemption feed, events,
 * the additive order keys). The human-readable contract is
 * `contracts/connectors/promotions.md`; the fixtures in
 * `contracts/connectors/fixtures/` are the source of truth for shapes and
 * are checked against the validators here.
 *
 * Served by `$lib/server/admin-api/discounts.ts` (/api/v1/admin/discounts…).
 * Every shape is additive to `api_version 2026-12-25`.
 *
 * Money is integer satang. Times are ISO-8601 UTC. IDs are opaque.
 */

// ─── Constants ──────────────────────────────────────────────

export const PROMOTIONS_API_VERSION = "2026-12-25";

/** Admin API scopes the promotion endpoints need. Granted on request only. */
export const DISCOUNT_SCOPES = ["discounts:read", "discounts:write"] as const;
export type DiscountScope = (typeof DISCOUNT_SCOPES)[number];

/** `GET /connectors/{id}/health` capability strings. */
export const DISCOUNT_CAPABILITIES = [
  "discounts.v2",
  "discounts.central_reserve",
] as const;
export type DiscountCapability = (typeof DISCOUNT_CAPABILITIES)[number];

/** Thin webhook events about discount uses on Khao Pad orders. */
export const DISCOUNT_EVENTS = [
  "discount.reserved",
  "discount.redeemed",
  "discount.released",
  "discount.updated",
] as const;
export type DiscountEvent = (typeof DISCOUNT_EVENTS)[number];

export const PROMOTION_TYPES = [
  "amount_off_products",
  "amount_off_order",
  "buy_x_get_y",
  "gift_with_purchase",
  "free_gift",
  "free_shipping",
  "spend_tiers",
] as const;
export type PromotionType = (typeof PROMOTION_TYPES)[number];

export const DISCOUNT_CLASSES = ["product", "order", "shipping"] as const;
export type DiscountClass = (typeof DISCOUNT_CLASSES)[number];

export const PROMOTION_STATUSES = [
  "draft",
  "active",
  "paused",
  "ended",
  "archived",
] as const;
export type PromotionStatus = (typeof PROMOTION_STATUSES)[number];

/** Upper bound on items in one codes or disable batch. */
export const MAX_CODES_PER_BATCH = 500;

/**
 * Code rule every channel enforces: upper-case A–Z, 0–9 and single
 * hyphens between groups, 4–32 characters. Compare after trim +
 * upper-case.
 */
export const PROMOTION_CODE_RE = /^(?=.{4,32}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
/** E.164, e.g. +66812345678. */
export const E164_RE = /^\+[1-9]\d{6,14}$/;

/** Class a type belongs to (spend tiers with targets run as product). */
export function classForType(
  type: PromotionType,
  hasTargets = false,
): DiscountClass {
  switch (type) {
    case "amount_off_products":
    case "buy_x_get_y":
    case "gift_with_purchase":
    case "free_gift":
      return "product";
    case "free_shipping":
      return "shipping";
    case "spend_tiers":
      return hasTargets ? "product" : "order";
    case "amount_off_order":
      return "order";
  }
}

// ─── Promotion (neutral form, minus channels) ───────────────

export type PromotionValue = {
  kind: "percent" | "fixed";
  /** 0 < percent ≤ 100, at most 2 decimals. */
  percent?: number | null;
  fixed_satang?: number | null;
  /** Fixed only: per item (true) or split across entitled items (false). */
  applies_on_each_item?: boolean;
  /** Cap on a percent discount ("20% up to ฿500"). */
  max_discount_satang?: number | null;
};

export type PromotionTargets = {
  scope: "all" | "products" | "variants" | "collections";
  product_skus?: string[];
  variant_skus?: string[];
  /** Khao Pad collection slug or id (from GET /collections). */
  collection_refs?: string[];
  exclude_variant_skus?: string[];
  exclude_on_sale?: boolean;
};

export type PromotionTier = {
  min_subtotal_satang?: number | null;
  min_quantity?: number | null;
  value: PromotionValue;
};

export type PromotionConditions = {
  min_subtotal_satang?: number | null;
  min_quantity?: number | null;
  /** BXGY / GWP prerequisite: quantity OR amount of these items. */
  buys?: {
    items: PromotionTargets;
    quantity?: number | null;
    amount_satang?: number | null;
  } | null;
  tiers?: PromotionTier[] | null;
};

export type BxgyRewards = {
  items: PromotionTargets;
  quantity: number;
  /** 100 = free. */
  percent: number;
};

export type GiftRewards = {
  gift_variant_sku: string;
  quantity: number;
  auto_add: boolean;
  when_out_of_stock: "skip" | "block";
};

export type PromotionEligibility = {
  customers: "all" | "listed" | "segment";
  customer_refs?: string[];
  /** Lower-case. */
  emails?: string[];
  /** E.164. */
  phones?: string[];
  /** first_order | members | tier:<id> */
  segment?: string | null;
  signed_in_only?: boolean;
};

export type CombinesWith = {
  product: boolean;
  order: boolean;
  shipping: boolean;
};

export type CodeSet =
  | { kind: "shared"; shared_code: string }
  | {
      kind: "unique";
      unique?: {
        max_uses_per_code?: number | null;
        expiry?:
          | { mode: "none" }
          | { mode: "relative"; days_from_issue: number }
          | { mode: "absolute"; at: string };
        bind?: "none" | "customer" | "email" | "phone" | "email_or_phone";
      };
    };

/** Body of `PUT /discounts/by-external/{external_id}`. */
export type PromotionUpsert = {
  version: number;
  title: string;
  title_localizations?: { th?: string; en?: string };
  status: PromotionStatus;
  type: PromotionType;
  class?: DiscountClass;
  method: "code" | "automatic";
  value?: PromotionValue | null;
  targets?: PromotionTargets | null;
  conditions?: PromotionConditions | null;
  rewards?: BxgyRewards | GiftRewards | null;
  /** free_shipping: only shipping rates ≤ this qualify. */
  max_shipping_satang?: number | null;
  /** free_shipping: where it applies. */
  destinations?: { countries?: string[]; postcodes?: string[] } | null;
  eligibility?: PromotionEligibility | null;
  combines_with?: CombinesWith | null;
  uses_per_order_limit?: number | null;
  starts_at?: string | null;
  ends_at?: string | null;
  caps?: {
    total_uses?: number | null;
    per_customer?: number | null;
    budget_satang?: number | null;
  } | null;
  redemption_scope?: "global" | "per_channel";
  offline_policy?: "accept" | "reject";
  campaign_id?: string | null;
  priority?: number;
  code_set?: CodeSet | null;
};

export type ContractWarning = {
  code: string;
  message: string;
  details?: Record<string, unknown>;
};

export type PromotionUpsertResponse =
  | {
      id: string;
      external_id: string;
      version: number;
      applied: true;
      status: PromotionStatus;
      warnings: ContractWarning[];
    }
  | {
      id: string;
      external_id: string;
      /** The version Khao Pad already holds. */
      version: number;
      applied: false;
      reason: "stale_version";
      status: PromotionStatus;
      warnings: ContractWarning[];
    };

/** `GET /discounts`, `GET /discounts/{id}` resource. */
export type DiscountResource = Omit<PromotionUpsert, "version"> & {
  id: string;
  external_id: string | null;
  /** null for local promotions. */
  version: number | null;
  /** `local` or `connector:<connector_id>`. */
  source: string;
  class: DiscountClass;
  paused_locally: boolean;
  counts: { reserved: number; redeemed: number; codes: number };
  created_at: string;
  updated_at: string;
};

// ─── Codes ──────────────────────────────────────────────────

export type CodeAddItem = {
  code: string;
  external_ref: string;
  customer_ref?: string | null;
  customer_email?: string | null;
  customer_phone?: string | null;
  expires_at?: string | null;
  max_uses?: number | null;
};

export type CodeAddRequest = { codes: CodeAddItem[] };

export type CodeAddResult = {
  external_ref: string;
  code: string;
  result: "created" | "exists" | "code_taken" | "invalid";
  id?: string;
  error?: { code: string; message: string };
};

export type CodeAddResponse = { results: CodeAddResult[] };

export type CodeDisableItem = {
  external_ref?: string;
  code?: string;
  reason: "used_elsewhere" | "manual" | "expired";
};

export type CodeDisableRequest = { codes: CodeDisableItem[] };

export type CodeDisableResult = {
  external_ref: string | null;
  code: string | null;
  result: "disabled" | "already_disabled" | "not_found" | "held_by_order";
  order_number?: string;
};

export type CodeDisableResponse = { results: CodeDisableResult[] };

export type PromotionStatusRequest = {
  status: "active" | "paused" | "archived";
};

export type PromotionStatusResponse = {
  id: string;
  external_id: string;
  status: PromotionStatus;
  paused_locally: boolean;
  updated_at: string;
};

export type DiscountUsage = {
  discount_id: string;
  external_id: string | null;
  reserved: number;
  redeemed: number;
  released_30d: number;
  discount_satang: number;
  orders: number;
  by_code_status: {
    active: number;
    used: number;
    disabled: number;
    expired: number;
  };
  as_of: string;
};

export type RedemptionStatus = "reserved" | "redeemed" | "released";
export type CentralStatus =
  "pending" | "reserved" | "committed" | "released" | "conflict";

export type DiscountRedemption = {
  id: string;
  discount_id: string;
  discount_external_id: string | null;
  code: string | null;
  code_external_ref: string | null;
  order_id: string;
  order_number: string;
  status: RedemptionStatus;
  amount_satang: number;
  /** null without customers:read. */
  customer: { email: string | null; phone: string | null } | null;
  channel: string;
  central_status: CentralStatus | null;
  updated_at: string;
};

// ─── Events ─────────────────────────────────────────────────

export type DiscountUseEventData = {
  discount_id: string;
  external_id: string | null;
  code: string | null;
  code_external_ref: string | null;
  order_id: string;
  order_number: string;
  channel: string;
  central_status: CentralStatus | null;
  updated_at: string;
  amount_satang?: number;
  reason?: "cancelled" | "expired";
};

export type DiscountUpdatedEventData = {
  discount_id: string;
  external_id: string | null;
  status: PromotionStatus;
  paused_locally: boolean;
  updated_at: string;
};

export type DiscountEventBody = {
  id: string;
  type: DiscountEvent;
  created_at: string;
  api_version: typeof PROMOTIONS_API_VERSION;
  data: DiscountUseEventData | DiscountUpdatedEventData;
};

// ─── Order payload additions ────────────────────────────────

export type OrderDiscountV2 = {
  id: string;
  discount_id: string;
  external_id: string | null;
  code: string | null;
  code_external_ref: string | null;
  title: string | null;
  type: PromotionType;
  class: DiscountClass;
  value: PromotionValue | null;
  amount_satang: number;
  campaign_id: string | null;
};

export type LineDiscountAllocation = {
  order_discount_id: string;
  amount_satang: number;
};

// ─── Validation ─────────────────────────────────────────────

export type ValidationResult = { ok: true } | { ok: false; errors: string[] };

type Obj = Record<string, unknown>;

class Checker {
  errors: string[] = [];
  fail(path: string, msg: string) {
    this.errors.push(`${path}: ${msg}`);
  }
  obj(v: unknown, path: string): v is Obj {
    if (typeof v === "object" && v !== null && !Array.isArray(v)) return true;
    this.fail(path, "must be an object");
    return false;
  }
  str(v: unknown, path: string, opts: { nullable?: boolean } = {}) {
    if (v === null && opts.nullable) return;
    if (typeof v !== "string" || v.length === 0)
      this.fail(path, "must be a non-empty string");
  }
  int(
    v: unknown,
    path: string,
    opts: { min?: number; max?: number; nullable?: boolean } = {},
  ) {
    if (v === null && opts.nullable) return;
    if (!Number.isSafeInteger(v)) {
      this.fail(path, "must be an integer");
      return;
    }
    const n = v as number;
    if (opts.min !== undefined && n < opts.min)
      this.fail(path, `must be ≥ ${opts.min}`);
    if (opts.max !== undefined && n > opts.max)
      this.fail(path, `must be ≤ ${opts.max}`);
  }
  bool(v: unknown, path: string) {
    if (typeof v !== "boolean") this.fail(path, "must be a boolean");
  }
  oneOf(v: unknown, path: string, allowed: readonly unknown[]) {
    if (!allowed.includes(v))
      this.fail(path, `must be one of ${allowed.join(" | ")}`);
  }
  iso(v: unknown, path: string, opts: { nullable?: boolean } = {}) {
    if (v === null && opts.nullable) return;
    if (
      typeof v !== "string" ||
      !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(
        v,
      ) ||
      Number.isNaN(Date.parse(v))
    )
      this.fail(path, "must be an ISO-8601 timestamp");
  }
  strArray(v: unknown, path: string, re?: RegExp) {
    if (!Array.isArray(v)) {
      this.fail(path, "must be an array");
      return;
    }
    v.forEach((s, i) => {
      if (typeof s !== "string" || s.length === 0)
        this.fail(`${path}[${i}]`, "must be a non-empty string");
      else if (re && !re.test(s)) this.fail(`${path}[${i}]`, "invalid format");
    });
  }
  keys(v: Obj, path: string, allowed: readonly string[]) {
    for (const k of Object.keys(v)) {
      if (!allowed.includes(k)) this.fail(`${path}.${k}`, "unknown key");
    }
  }
  result(): ValidationResult {
    return this.errors.length
      ? { ok: false, errors: this.errors }
      : { ok: true };
  }
}

function has(o: Obj, k: string): boolean {
  return o[k] !== undefined && o[k] !== null;
}

function checkPercent(c: Checker, v: unknown, path: string) {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0 || v > 100) {
    c.fail(path, "must be a number with 0 < percent ≤ 100");
    return;
  }
  if (Math.round(v * 100) !== v * 100) c.fail(path, "at most 2 decimals");
}

function checkValue(c: Checker, v: unknown, path: string) {
  if (!c.obj(v, path)) return;
  c.keys(v, path, [
    "kind",
    "percent",
    "fixed_satang",
    "applies_on_each_item",
    "max_discount_satang",
  ]);
  c.oneOf(v.kind, `${path}.kind`, ["percent", "fixed"]);
  if (v.kind === "percent") {
    checkPercent(c, v.percent, `${path}.percent`);
    if (has(v, "fixed_satang"))
      c.fail(`${path}.fixed_satang`, "must be null for kind=percent");
  }
  if (v.kind === "fixed") {
    c.int(v.fixed_satang, `${path}.fixed_satang`, { min: 1 });
    if (has(v, "percent"))
      c.fail(`${path}.percent`, "must be null for kind=fixed");
    if (has(v, "max_discount_satang"))
      c.fail(`${path}.max_discount_satang`, "only applies to kind=percent");
  }
  if (v.applies_on_each_item !== undefined)
    c.bool(v.applies_on_each_item, `${path}.applies_on_each_item`);
  if (has(v, "max_discount_satang"))
    c.int(v.max_discount_satang, `${path}.max_discount_satang`, { min: 1 });
}

function checkTargets(c: Checker, v: unknown, path: string) {
  if (!c.obj(v, path)) return;
  c.keys(v, path, [
    "scope",
    "product_skus",
    "variant_skus",
    "collection_refs",
    "exclude_variant_skus",
    "exclude_on_sale",
  ]);
  c.oneOf(v.scope, `${path}.scope`, [
    "all",
    "products",
    "variants",
    "collections",
  ]);
  for (const k of [
    "product_skus",
    "variant_skus",
    "collection_refs",
    "exclude_variant_skus",
  ]) {
    if (v[k] !== undefined) c.strArray(v[k], `${path}.${k}`);
  }
  const need: Record<string, string> = {
    products: "product_skus",
    variants: "variant_skus",
    collections: "collection_refs",
  };
  const key = need[v.scope as string];
  if (key && !(Array.isArray(v[key]) && (v[key] as unknown[]).length > 0))
    c.fail(`${path}.${key}`, `required for scope=${v.scope as string}`);
  if (v.exclude_on_sale !== undefined)
    c.bool(v.exclude_on_sale, `${path}.exclude_on_sale`);
}

function checkMinimum(c: Checker, v: Obj, path: string) {
  if (has(v, "min_subtotal_satang"))
    c.int(v.min_subtotal_satang, `${path}.min_subtotal_satang`, { min: 0 });
  if (has(v, "min_quantity"))
    c.int(v.min_quantity, `${path}.min_quantity`, { min: 1 });
  if (has(v, "min_subtotal_satang") && has(v, "min_quantity"))
    c.fail(path, "set min_subtotal_satang or min_quantity, not both");
}

function checkCode(c: Checker, v: unknown, path: string) {
  if (typeof v !== "string" || !PROMOTION_CODE_RE.test(v))
    c.fail(
      path,
      "must be 4–32 upper-case A–Z / 0–9 with single hyphens between groups",
    );
}

function checkEmail(c: Checker, v: unknown, path: string) {
  if (
    typeof v !== "string" ||
    v !== v.trim().toLowerCase() ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)
  )
    c.fail(path, "must be a lower-case email address");
}

/** Validate a `PUT /discounts/by-external/{external_id}` body. */
export function validatePromotionUpsert(body: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(body, "body")) return c.result();
  const b = body;
  c.keys(b, "body", [
    "version",
    "title",
    "title_localizations",
    "status",
    "type",
    "class",
    "method",
    "value",
    "targets",
    "conditions",
    "rewards",
    "max_shipping_satang",
    "destinations",
    "eligibility",
    "combines_with",
    "uses_per_order_limit",
    "starts_at",
    "ends_at",
    "caps",
    "redemption_scope",
    "offline_policy",
    "campaign_id",
    "priority",
    "code_set",
  ]);
  c.int(b.version, "version", { min: 1 });
  c.str(b.title, "title");
  if (typeof b.title === "string" && b.title.length > 200)
    c.fail("title", "at most 200 characters");
  if (
    b.title_localizations !== undefined &&
    c.obj(b.title_localizations, "title_localizations")
  ) {
    c.keys(b.title_localizations, "title_localizations", ["th", "en"]);
    for (const [k, s] of Object.entries(b.title_localizations))
      c.str(s, `title_localizations.${k}`);
  }
  c.oneOf(b.status, "status", PROMOTION_STATUSES);
  c.oneOf(b.type, "type", PROMOTION_TYPES);
  c.oneOf(b.method, "method", ["code", "automatic"]);
  const type = b.type as PromotionType;
  const hasTargets = has(b, "targets");

  if (b.class !== undefined && PROMOTION_TYPES.includes(type)) {
    c.oneOf(b.class, "class", DISCOUNT_CLASSES);
    if (b.class !== classForType(type, hasTargets))
      c.fail(
        "class",
        `must be ${classForType(type, hasTargets)} for type=${type}`,
      );
  }

  const needsValue =
    type === "amount_off_products" || type === "amount_off_order";
  if (needsValue) checkValue(c, b.value, "value");
  else if (has(b, "value")) c.fail("value", `must be null for type=${type}`);

  if (hasTargets) checkTargets(c, b.targets, "targets");
  if (type === "amount_off_products" && !hasTargets)
    c.fail("targets", "required for type=amount_off_products");

  const cond =
    has(b, "conditions") && c.obj(b.conditions, "conditions")
      ? (b.conditions as Obj)
      : null;
  if (cond) {
    c.keys(cond, "conditions", [
      "min_subtotal_satang",
      "min_quantity",
      "buys",
      "tiers",
    ]);
    checkMinimum(c, cond, "conditions");
    if (has(cond, "buys") && c.obj(cond.buys, "conditions.buys")) {
      const buys = cond.buys as Obj;
      checkTargets(c, buys.items, "conditions.buys.items");
      const q = has(buys, "quantity");
      const a = has(buys, "amount_satang");
      if (q === a)
        c.fail(
          "conditions.buys",
          "set exactly one of quantity or amount_satang",
        );
      if (q) c.int(buys.quantity, "conditions.buys.quantity", { min: 1 });
      if (a)
        c.int(buys.amount_satang, "conditions.buys.amount_satang", { min: 1 });
    }
    if (has(cond, "tiers")) {
      if (!Array.isArray(cond.tiers) || cond.tiers.length === 0) {
        c.fail("conditions.tiers", "must be a non-empty array");
      } else {
        let prev = -1;
        cond.tiers.forEach((t, i) => {
          const p = `conditions.tiers[${i}]`;
          if (!c.obj(t, p)) return;
          checkMinimum(c, t, p);
          if (!has(t, "min_subtotal_satang") && !has(t, "min_quantity"))
            c.fail(p, "needs min_subtotal_satang or min_quantity");
          checkValue(c, t.value, `${p}.value`);
          const m = (t.min_subtotal_satang ?? t.min_quantity) as number;
          if (typeof m === "number") {
            if (m <= prev) c.fail(p, "tiers must be in ascending order");
            prev = m;
          }
        });
      }
    }
  }
  if (type === "spend_tiers" && !(cond && has(cond, "tiers")))
    c.fail("conditions.tiers", "required for type=spend_tiers");
  if (type === "buy_x_get_y" && !(cond && has(cond, "buys")))
    c.fail("conditions.buys", "required for type=buy_x_get_y");
  if (type !== "spend_tiers" && cond && has(cond, "tiers"))
    c.fail("conditions.tiers", "only for type=spend_tiers");

  if (type === "buy_x_get_y") {
    if (c.obj(b.rewards, "rewards")) {
      const r = b.rewards;
      c.keys(r, "rewards", ["items", "quantity", "percent"]);
      checkTargets(c, r.items, "rewards.items");
      c.int(r.quantity, "rewards.quantity", { min: 1 });
      checkPercent(c, r.percent, "rewards.percent");
    }
  } else if (type === "gift_with_purchase" || type === "free_gift") {
    if (c.obj(b.rewards, "rewards")) {
      const r = b.rewards;
      c.keys(r, "rewards", [
        "gift_variant_sku",
        "quantity",
        "auto_add",
        "when_out_of_stock",
      ]);
      c.str(r.gift_variant_sku, "rewards.gift_variant_sku");
      c.int(r.quantity, "rewards.quantity", { min: 1 });
      c.bool(r.auto_add, "rewards.auto_add");
      c.oneOf(r.when_out_of_stock, "rewards.when_out_of_stock", [
        "skip",
        "block",
      ]);
    }
    if (
      type === "free_gift" &&
      cond &&
      (has(cond, "min_subtotal_satang") ||
        has(cond, "min_quantity") ||
        has(cond, "buys"))
    )
      c.fail(
        "conditions",
        "free_gift has no conditions (use gift_with_purchase)",
      );
  } else if (has(b, "rewards")) {
    c.fail("rewards", `must be null for type=${type}`);
  }

  if (type === "free_shipping") {
    if (has(b, "max_shipping_satang"))
      c.int(b.max_shipping_satang, "max_shipping_satang", { min: 0 });
    if (has(b, "destinations") && c.obj(b.destinations, "destinations")) {
      c.keys(b.destinations, "destinations", ["countries", "postcodes"]);
      if (b.destinations.countries !== undefined)
        c.strArray(
          b.destinations.countries,
          "destinations.countries",
          /^[A-Z]{2}$/,
        );
      if (b.destinations.postcodes !== undefined)
        c.strArray(
          b.destinations.postcodes,
          "destinations.postcodes",
          /^\d{5}$/,
        );
    }
  } else {
    if (has(b, "max_shipping_satang"))
      c.fail("max_shipping_satang", "only for type=free_shipping");
    if (has(b, "destinations"))
      c.fail("destinations", "only for type=free_shipping");
  }

  if (has(b, "eligibility") && c.obj(b.eligibility, "eligibility")) {
    const e = b.eligibility;
    c.keys(e, "eligibility", [
      "customers",
      "customer_refs",
      "emails",
      "phones",
      "segment",
      "signed_in_only",
    ]);
    c.oneOf(e.customers, "eligibility.customers", ["all", "listed", "segment"]);
    if (e.customer_refs !== undefined)
      c.strArray(e.customer_refs, "eligibility.customer_refs");
    if (e.emails !== undefined) {
      if (Array.isArray(e.emails))
        e.emails.forEach((m, i) =>
          checkEmail(c, m, `eligibility.emails[${i}]`),
        );
      else c.fail("eligibility.emails", "must be an array");
    }
    if (e.phones !== undefined)
      c.strArray(e.phones, "eligibility.phones", E164_RE);
    if (has(e, "segment")) {
      if (
        typeof e.segment !== "string" ||
        !/^(first_order|members|tier:[A-Za-z0-9_-]+)$/.test(e.segment)
      )
        c.fail(
          "eligibility.segment",
          "must be first_order | members | tier:<id>",
        );
    }
    if (e.customers === "segment" && !has(e, "segment"))
      c.fail("eligibility.segment", "required for customers=segment");
    if (e.signed_in_only !== undefined)
      c.bool(e.signed_in_only, "eligibility.signed_in_only");
  }

  if (has(b, "combines_with") && c.obj(b.combines_with, "combines_with")) {
    c.keys(b.combines_with, "combines_with", DISCOUNT_CLASSES);
    for (const k of DISCOUNT_CLASSES)
      c.bool(b.combines_with[k], `combines_with.${k}`);
  }
  if (has(b, "uses_per_order_limit")) {
    c.int(b.uses_per_order_limit, "uses_per_order_limit", { min: 1 });
    if (type !== "buy_x_get_y")
      c.fail("uses_per_order_limit", "only for type=buy_x_get_y");
  }
  c.iso(b.starts_at ?? null, "starts_at", { nullable: true });
  c.iso(b.ends_at ?? null, "ends_at", { nullable: true });
  if (
    typeof b.starts_at === "string" &&
    typeof b.ends_at === "string" &&
    Date.parse(b.ends_at) <= Date.parse(b.starts_at)
  )
    c.fail("ends_at", "must be after starts_at");
  if (has(b, "caps") && c.obj(b.caps, "caps")) {
    c.keys(b.caps, "caps", ["total_uses", "per_customer", "budget_satang"]);
    for (const k of ["total_uses", "per_customer", "budget_satang"])
      c.int(b.caps[k] ?? null, `caps.${k}`, { min: 1, nullable: true });
  }
  if (b.redemption_scope !== undefined)
    c.oneOf(b.redemption_scope, "redemption_scope", ["global", "per_channel"]);
  if (b.offline_policy !== undefined)
    c.oneOf(b.offline_policy, "offline_policy", ["accept", "reject"]);
  c.str(b.campaign_id ?? null, "campaign_id", { nullable: true });
  if (b.priority !== undefined) c.int(b.priority, "priority");

  if (b.method === "code") {
    if (!has(b, "code_set")) c.fail("code_set", "required for method=code");
    else if (c.obj(b.code_set, "code_set")) {
      const cs = b.code_set;
      c.oneOf(cs.kind, "code_set.kind", ["shared", "unique"]);
      if (cs.kind === "shared") {
        c.keys(cs, "code_set", ["kind", "shared_code"]);
        checkCode(c, cs.shared_code, "code_set.shared_code");
      }
      if (cs.kind === "unique") {
        c.keys(cs, "code_set", ["kind", "unique"]);
        if (cs.unique !== undefined && c.obj(cs.unique, "code_set.unique")) {
          const u = cs.unique;
          c.keys(u, "code_set.unique", ["max_uses_per_code", "expiry", "bind"]);
          c.int(
            u.max_uses_per_code ?? null,
            "code_set.unique.max_uses_per_code",
            { min: 1, nullable: true },
          );
          if (u.bind !== undefined)
            c.oneOf(u.bind, "code_set.unique.bind", [
              "none",
              "customer",
              "email",
              "phone",
              "email_or_phone",
            ]);
          if (
            u.expiry !== undefined &&
            c.obj(u.expiry, "code_set.unique.expiry")
          ) {
            const x = u.expiry;
            c.oneOf(x.mode, "code_set.unique.expiry.mode", [
              "none",
              "relative",
              "absolute",
            ]);
            if (x.mode === "relative")
              c.int(
                x.days_from_issue,
                "code_set.unique.expiry.days_from_issue",
                { min: 1, max: 3650 },
              );
            if (x.mode === "absolute") c.iso(x.at, "code_set.unique.expiry.at");
          }
        }
      }
    }
  } else if (has(b, "code_set")) {
    c.fail("code_set", "must be null for method=automatic");
  }
  return c.result();
}

/** Validate a `POST …/codes` body. */
export function validateCodeAddRequest(body: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(body, "body")) return c.result();
  c.keys(body, "body", ["codes"]);
  const codes = body.codes;
  if (!Array.isArray(codes) || codes.length === 0) {
    c.fail("codes", "must be a non-empty array");
    return c.result();
  }
  if (codes.length > MAX_CODES_PER_BATCH)
    c.fail("codes", `at most ${MAX_CODES_PER_BATCH} per request`);
  codes.forEach((item, i) => {
    const p = `codes[${i}]`;
    if (!c.obj(item, p)) return;
    c.keys(item, p, [
      "code",
      "external_ref",
      "customer_ref",
      "customer_email",
      "customer_phone",
      "expires_at",
      "max_uses",
    ]);
    checkCode(c, item.code, `${p}.code`);
    c.str(item.external_ref, `${p}.external_ref`);
    c.str(item.customer_ref ?? null, `${p}.customer_ref`, { nullable: true });
    if (has(item, "customer_email"))
      checkEmail(c, item.customer_email, `${p}.customer_email`);
    if (
      has(item, "customer_phone") &&
      !(
        typeof item.customer_phone === "string" &&
        E164_RE.test(item.customer_phone)
      )
    )
      c.fail(`${p}.customer_phone`, "must be E.164 (+66…)");
    c.iso(item.expires_at ?? null, `${p}.expires_at`, { nullable: true });
    c.int(item.max_uses ?? null, `${p}.max_uses`, { min: 1, nullable: true });
  });
  return c.result();
}

/** Validate a `POST …/codes/disable` body. */
export function validateCodeDisableRequest(body: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(body, "body")) return c.result();
  c.keys(body, "body", ["codes"]);
  const codes = body.codes;
  if (!Array.isArray(codes) || codes.length === 0) {
    c.fail("codes", "must be a non-empty array");
    return c.result();
  }
  if (codes.length > MAX_CODES_PER_BATCH)
    c.fail("codes", `at most ${MAX_CODES_PER_BATCH} per request`);
  codes.forEach((item, i) => {
    const p = `codes[${i}]`;
    if (!c.obj(item, p)) return;
    c.keys(item, p, ["external_ref", "code", "reason"]);
    if (!has(item, "external_ref") && !has(item, "code"))
      c.fail(p, "needs external_ref or code");
    if (has(item, "external_ref"))
      c.str(item.external_ref, `${p}.external_ref`);
    if (has(item, "code")) checkCode(c, item.code, `${p}.code`);
    c.oneOf(item.reason, `${p}.reason`, [
      "used_elsewhere",
      "manual",
      "expired",
    ]);
  });
  return c.result();
}

/** Validate a `POST …/status` body. */
export function validatePromotionStatusRequest(
  body: unknown,
): ValidationResult {
  const c = new Checker();
  if (!c.obj(body, "body")) return c.result();
  c.keys(body, "body", ["status"]);
  c.oneOf(body.status, "status", ["active", "paused", "archived"]);
  return c.result();
}

/** Validate one `GET /discount-redemptions` item. */
export function validateRedemption(item: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(item, "redemption")) return c.result();
  const r = item;
  c.str(r.id, "id");
  c.str(r.discount_id, "discount_id");
  c.str(r.discount_external_id, "discount_external_id", { nullable: true });
  if (r.code !== null) checkCode(c, r.code, "code");
  c.str(r.code_external_ref, "code_external_ref", { nullable: true });
  c.str(r.order_id, "order_id");
  c.str(r.order_number, "order_number");
  c.oneOf(r.status, "status", ["reserved", "redeemed", "released"]);
  c.int(r.amount_satang, "amount_satang", { min: 0 });
  if (r.customer !== null && c.obj(r.customer, "customer")) {
    if (r.customer.email !== null)
      checkEmail(c, r.customer.email, "customer.email");
    if (
      r.customer.phone !== null &&
      !(typeof r.customer.phone === "string" && E164_RE.test(r.customer.phone))
    )
      c.fail("customer.phone", "must be E.164");
  }
  c.str(r.channel, "channel");
  if (r.central_status !== null)
    c.oneOf(r.central_status, "central_status", [
      "pending",
      "reserved",
      "committed",
      "released",
      "conflict",
    ]);
  c.iso(r.updated_at, "updated_at");
  return c.result();
}

/** Validate a discount event body (thin, like order events). */
export function validateDiscountEvent(body: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(body, "body")) return c.result();
  c.keys(body, "body", ["id", "type", "created_at", "api_version", "data"]);
  c.str(body.id, "id");
  c.oneOf(body.type, "type", DISCOUNT_EVENTS);
  c.iso(body.created_at, "created_at");
  c.oneOf(body.api_version, "api_version", [PROMOTIONS_API_VERSION]);
  if (!c.obj(body.data, "data")) return c.result();
  const d = body.data;
  c.str(d.discount_id, "data.discount_id");
  c.str(d.external_id, "data.external_id", { nullable: true });
  c.iso(d.updated_at, "data.updated_at");
  if (body.type === "discount.updated") {
    c.keys(d, "data", [
      "discount_id",
      "external_id",
      "status",
      "paused_locally",
      "updated_at",
    ]);
    c.oneOf(d.status, "data.status", PROMOTION_STATUSES);
    c.bool(d.paused_locally, "data.paused_locally");
    return c.result();
  }
  c.keys(d, "data", [
    "discount_id",
    "external_id",
    "code",
    "code_external_ref",
    "order_id",
    "order_number",
    "channel",
    "central_status",
    "updated_at",
    "amount_satang",
    "reason",
  ]);
  if (d.code !== null) checkCode(c, d.code, "data.code");
  c.str(d.code_external_ref, "data.code_external_ref", { nullable: true });
  c.str(d.order_id, "data.order_id");
  c.str(d.order_number, "data.order_number");
  c.str(d.channel, "data.channel");
  if (d.central_status !== null)
    c.oneOf(d.central_status, "data.central_status", [
      "pending",
      "reserved",
      "committed",
      "released",
      "conflict",
    ]);
  if (body.type === "discount.redeemed")
    c.int(d.amount_satang, "data.amount_satang", { min: 0 });
  else if (d.amount_satang !== undefined)
    c.fail("data.amount_satang", "only on discount.redeemed");
  if (body.type === "discount.released")
    c.oneOf(d.reason, "data.reason", ["cancelled", "expired"]);
  else if (d.reason !== undefined)
    c.fail("data.reason", "only on discount.released");
  return c.result();
}

/**
 * Money invariants Tonbab asserts on an order carrying the v2 keys:
 *   Σ discounts[].amount = amounts.discount
 *   per line Σ discount_allocations = discount_allocated
 *   Σ lines' discount_allocated + amounts.shipping_discount = amounts.discount
 *   total = subtotal − discount + shipping + tax
 *   gift lines net to 0
 */
export function checkOrderDiscountInvariants(order: unknown): ValidationResult {
  const c = new Checker();
  if (!c.obj(order, "order")) return c.result();
  const amounts = order.amounts as Obj;
  const discounts = order.discounts as Obj[];
  const lines = order.lines as Obj[];
  if (
    !c.obj(amounts, "amounts") ||
    !Array.isArray(discounts) ||
    !Array.isArray(lines)
  ) {
    c.fail("order", "needs amounts, discounts[] and lines[]");
    return c.result();
  }
  const n = (v: unknown) => (typeof v === "number" ? v : NaN);
  const discount = n(amounts.discount_satang);
  const shipDiscount = n(amounts.shipping_discount_satang);
  c.int(shipDiscount, "amounts.shipping_discount_satang", { min: 0 });
  const ids = new Set<string>();
  let sumDiscounts = 0;
  discounts.forEach((d, i) => {
    const p = `discounts[${i}]`;
    c.str(d.id, `${p}.id`);
    ids.add(d.id as string);
    c.oneOf(d.type, `${p}.type`, PROMOTION_TYPES);
    c.oneOf(d.class, `${p}.class`, DISCOUNT_CLASSES);
    c.int(d.amount_satang, `${p}.amount_satang`, { min: 0 });
    sumDiscounts += n(d.amount_satang);
  });
  if (sumDiscounts !== discount)
    c.fail(
      "discounts",
      `Σ amount_satang ${sumDiscounts} ≠ amounts.discount_satang ${discount}`,
    );
  let sumLines = 0;
  lines.forEach((l, i) => {
    const p = `lines[${i}]`;
    c.bool(l.is_gift, `${p}.is_gift`);
    const allocs = l.discount_allocations as Obj[];
    if (!Array.isArray(allocs)) {
      c.fail(`${p}.discount_allocations`, "must be an array");
      return;
    }
    let s = 0;
    for (const a of allocs) {
      if (!ids.has(a.order_discount_id as string))
        c.fail(
          `${p}.discount_allocations`,
          `unknown order_discount_id ${String(a.order_discount_id)}`,
        );
      s += n(a.amount_satang);
    }
    if (s !== n(l.discount_allocated_satang))
      c.fail(
        p,
        `Σ discount_allocations ${s} ≠ discount_allocated_satang ${String(l.discount_allocated_satang)}`,
      );
    if (n(l.discount_allocated_satang) > n(l.line_subtotal_satang))
      c.fail(p, "allocation exceeds line subtotal");
    if (
      l.is_gift === true &&
      n(l.discount_allocated_satang) !== n(l.line_subtotal_satang)
    )
      c.fail(p, "a gift line must net to 0");
    sumLines += n(l.discount_allocated_satang);
  });
  if (sumLines + shipDiscount !== discount)
    c.fail(
      "lines",
      `Σ line allocations ${sumLines} + shipping discount ${shipDiscount} ≠ discount ${discount}`,
    );
  const total =
    n(amounts.subtotal_satang) -
    discount +
    n(amounts.shipping_satang) +
    n(amounts.tax_satang);
  if (total !== n(amounts.total_satang))
    c.fail(
      "amounts",
      `total ${String(amounts.total_satang)} ≠ subtotal − discount + shipping + tax (${total})`,
    );
  const shipping = order.shipping as Obj | null;
  if (shipping && n(shipping.discount_satang) !== shipDiscount)
    c.fail(
      "shipping.discount_satang",
      "must equal amounts.shipping_discount_satang",
    );
  return c.result();
}
