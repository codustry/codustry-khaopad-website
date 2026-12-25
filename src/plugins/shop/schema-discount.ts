/**
 * Discount codes — v3.5 addition to the shop plugin.
 *
 * Lifted from the BACtrack reference (codustry/bactrack-website) with
 * schema tightened for D1's constraints. Two tables:
 *   - shop_discount_codes: the code itself + its rules
 *   - shop_discount_redemptions: audit log of which order used which
 *     code, so per-customer limits are enforceable
 *
 * Design decisions (from #60 issue spec):
 *
 * 1. **Three kinds**: fixed_satang (flat off), percent (fraction off),
 *    free_shipping (zeroes the shipping line). Not a stacking model —
 *    one code per order, matches Shopify Basic. BOGO/tiered ships in
 *    a v3.6+ discount-engine plugin if demand shows up.
 *
 * 2. **Redemption caps**: `maxRedemptions` (global) + `maxPerCustomer`
 *    (guest = keyed by email, signed-in = keyed by user id). NULL
 *    on either means unlimited.
 *
 * 3. **Time window**: startsAt + endsAt, both ISO strings. NULL
 *    endsAt = never expires. Server-side validation only — client-side
 *    disabling of "apply" button is an escape hatch, not a security
 *    boundary.
 *
 * 4. **Repurposed cart.discountCode**: the existing `discountCode`
 *    column (from v3.4 attribution stash) now also stores real
 *    discount codes when they're applied. The write-guard from v3.4
 *    already handles the coexistence — `attribution:*` prefix vs
 *    plain code string. Webhook reads discountSnapshot from the
 *    order row (populated at checkout-start).
 *
 * 5. **discountSatang on order**: v3.2 already added the column;
 *    v3.5 now populates it via the discount-apply flow at checkout.
 */
import { sql } from "drizzle-orm";
import {
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const shopDiscountCodes = sqliteTable(
  "shop_discount_codes",
  {
    id: text("id").primaryKey(),
    /**
     * Case-insensitive lookup — canonicalized to UPPERCASE on write.
     *
     * D3 (0028): stays NOT NULL even for automatic discounts — SQLite
     * cannot drop NOT NULL via ALTER, and a table swap (with an
     * incoming FK from shop_discount_redemptions) buys nothing here.
     * Automatic rows carry an auto-generated `AUTO-<nanoid>` sentinel
     * (see createDiscount). 0052: unique-code promotions carry a
     * `SET-<nanoid>` sentinel the same way. Checkout looks codes up in
     * shop_discount_redeem_codes only, where sentinels never appear, so
     * a sentinel can never be typed in.
     */
    code: text("code").notNull(),
    /**
     * D3 (0028): 'code' = customer types it at checkout;
     * 'automatic' = evaluated for every checkout while active
     * (windows/caps/min-order all apply identically).
     */
    method: text("method", { enum: ["code", "automatic"] })
      .notNull()
      .default("code"),
    kind: text("kind", {
      enum: ["fixed_satang", "percent", "free_shipping"],
    }).notNull(),
    /**
     * For `fixed_satang`: how much to subtract (in satang).
     * For `percent`: percentage as a decimal (10.5 = 10.5% off).
     * For `free_shipping`: ignored (write 0).
     */
    valueSatang: integer("value_satang"),
    valuePercent: real("value_percent"),
    /** NULL = unlimited global redemptions. */
    maxRedemptions: integer("max_redemptions"),
    /** NULL = unlimited per-customer. Guest keyed by email, user by id. */
    maxPerCustomer: integer("max_per_customer"),
    /**
     * Minimum order subtotal (satang) for the code to be applicable.
     * NULL = no minimum. Merchant-controlled soft floor.
     */
    minOrderSatang: integer("min_order_satang"),
    startsAt: text("starts_at"),
    endsAt: text("ends_at"),
    /** true = code accepts new redemptions. false = disabled. */
    active: integer("active", { mode: "boolean" }).notNull().default(true),
    /** Human-readable description; shown in the admin only. */
    description: text("description"),
    createdBy: text("created_by"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),

    // ── Promotions v2 (0052). All nullable or defaulted: a v1 row keeps
    // exactly its v1 behaviour. Read by the v2 engine; the JSON columns
    // hold the neutral promotion shapes from
    // contracts/connectors/promotions.md.
    /** 1 = v1 semantics (kind/value/min order); 2 = v2 columns. */
    engineVersion: integer("engine_version").notNull().default(1),
    title: text("title"),
    titleLocalizationsJson: text("title_localizations_json"),
    /** NULL = derive from `kind`. */
    type: text("type"),
    /** product | order | shipping; NULL = derive (free_shipping → shipping, else order). */
    discountClass: text("discount_class"),
    valueJson: text("value_json"),
    targetsJson: text("targets_json"),
    conditionsJson: text("conditions_json"),
    rewardsJson: text("rewards_json"),
    eligibilityJson: text("eligibility_json"),
    /** NULL = combines with nothing (v1 behaviour). */
    combinesWithJson: text("combines_with_json"),
    usesPerOrderLimit: integer("uses_per_order_limit"),
    priority: integer("priority").notNull().default(0),
    campaignId: text("campaign_id"),
    /** NULL (one code, `code`) | shared | unique (codes in shop_discount_redeem_codes). */
    codeSetKind: text("code_set_kind"),
    /** Default per-code expiry, in days from issue, for codes issued locally. */
    codeExpiryDays: integer("code_expiry_days"),
    /** local | global (global = central reservation across channels). */
    redemptionScope: text("redemption_scope").notNull().default("local"),
    offlinePolicy: text("offline_policy").notNull().default("accept"),
    /** `local` or `connector:<connector_id>`. */
    source: text("source").notNull().default("local"),
    externalId: text("external_id"),
    externalVersion: integer("external_version"),
    /** Emergency pause on a connector-managed row. */
    pausedLocally: integer("paused_locally", { mode: "boolean" })
      .notNull()
      .default(false),
    archivedAt: text("archived_at"),
    // ── Promotions v2, Admin API (0071).
    /**
     * draft | active | paused | ended | archived. NULL on v1 rows: the
     * status is then derived from `active`. `active` stays the switch
     * checkout reads and is written as `status = 'active'`.
     */
    status: text("status"),
    /** free_shipping: `{ max_shipping_satang, destinations }`. */
    shippingJson: text("shipping_json"),
    /** Optional spend cap; reported, enforced by the connector. */
    budgetSatang: integer("budget_satang"),
    /** Code-set defaults (contract `code_set`) for codes added later. */
    codeSetJson: text("code_set_json"),
  },
  (t) => ({
    codeUnique: uniqueIndex("shop_discount_codes_code_unique").on(t.code),
    sourceExtUnique: uniqueIndex("shop_discount_codes_source_ext_uq")
      .on(t.source, t.externalId)
      .where(sql`${t.externalId} IS NOT NULL`),
  }),
);

/**
 * 0052: the codes a customer can type. Checkout looks codes up ONLY in
 * this table, so the AUTO-/SET- sentinels in `shop_discount_codes.code`
 * can never be redeemed by typing them in.
 *
 * One row per code. A promotion created with a single code gets one row
 * whose `code` equals the promotion's `code`; a unique-code promotion
 * gets one row per personal code.
 */
export const shopDiscountRedeemCodes = sqliteTable(
  "shop_discount_redeem_codes",
  {
    id: text("id").primaryKey(),
    discountId: text("discount_id")
      .notNull()
      .references(() => shopDiscountCodes.id, { onDelete: "cascade" }),
    /** Canonical upper-case. Unique across every promotion. */
    code: text("code").notNull(),
    /** NULL = unlimited (shared code), 1 = single use. */
    maxUses: integer("max_uses"),
    /**
     * Binding. When any of the three is set, the checkout identity must
     * match at least one: signed-in user id, lower-case email, or E.164
     * phone.
     */
    customerId: text("customer_id"),
    customerEmail: text("customer_email"),
    customerPhone: text("customer_phone"),
    /** Per-code expiry; the effective end is min(promotion ends_at, this). */
    expiresAt: text("expires_at"),
    status: text("status", { enum: ["active", "disabled"] })
      .notNull()
      .default("active"),
    /** manual | used_elsewhere | expired | connector */
    disabledReason: text("disabled_reason"),
    batchId: text("batch_id"),
    /** The connector's own id for this code. */
    externalRef: text("external_ref"),
    issuedAt: text("issued_at").notNull(),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    codeUnique: uniqueIndex("shop_discount_redeem_codes_code_uq").on(t.code),
    discountIdx: index("shop_discount_redeem_codes_discount_idx").on(
      t.discountId,
      t.status,
    ),
    extUnique: uniqueIndex("shop_discount_redeem_codes_ext_uq")
      .on(t.discountId, t.externalRef)
      .where(sql`${t.externalRef} IS NOT NULL`),
  }),
);

export const shopDiscountRedemptions = sqliteTable(
  "shop_discount_redemptions",
  {
    // Composite PK on (discountId, orderId) — one redemption per code
    // per order. Prevents double-counting if the webhook fires twice.
    discountId: text("discount_id")
      .notNull()
      .references(() => shopDiscountCodes.id, { onDelete: "cascade" }),
    orderId: text("order_id").notNull(),
    /** Redeemer identity — user id if signed in, else the email used at checkout. */
    userId: text("user_id"),
    userEmail: text("user_email"),
    /** How much this code took off — snapshotted at redemption time. */
    amountSatang: integer("amount_satang").notNull(),
    redeemedAt: text("redeemed_at").notNull(),
    /**
     * 0038: 'reserved' while the order is unpaid — it already counts
     * against the caps, so N open checkouts cannot all claim a
     * single-use code — and 'redeemed' once the order is paid. A
     * reservation is deleted when its order is cancelled or expires.
     */
    status: text("status", { enum: ["reserved", "redeemed"] })
      .notNull()
      .default("redeemed"),
    /** 0052: the redeem code used (the per-code cap key); NULL for automatics. */
    redeemCodeId: text("redeem_code_id"),
    /** 0052: E.164 phone, the third identity for per-customer caps. */
    customerPhone: text("customer_phone"),
    /** 0052: NULL (local only) | pending | reserved | committed | released | conflict. */
    centralStatus: text("central_status"),
    centralReservationId: text("central_reservation_id"),
    /** 0073: the connector that holds the central reservation. */
    centralConnectorId: text("central_connector_id"),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.discountId, t.orderId] }),
    codeIdx: index("shop_discount_redemptions_code_idx")
      .on(t.redeemCodeId)
      .where(sql`${t.redeemCodeId} IS NOT NULL`),
  }),
);

/**
 * 0071: the latest state of every use a promotion ever had on an order,
 * for the connector redemption feed (GET /discount-redemptions). Unlike
 * shop_discount_redemptions (live uses only: a released use is deleted
 * there so it stops counting), a released use stays here.
 */
export const shopDiscountRedemptionFeed = sqliteTable(
  "shop_discount_redemption_feed",
  {
    id: text("id").primaryKey(),
    discountId: text("discount_id").notNull(),
    orderId: text("order_id").notNull(),
    redeemCodeId: text("redeem_code_id"),
    status: text("status", {
      enum: ["reserved", "redeemed", "released"],
    }).notNull(),
    amountSatang: integer("amount_satang").notNull(),
    centralStatus: text("central_status"),
    /** released: cancelled | expired. */
    reason: text("reason"),
    createdAt: text("created_at").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => ({
    uq: uniqueIndex("shop_discount_redemption_feed_uq").on(
      t.discountId,
      t.orderId,
    ),
    updatedIdx: index("shop_discount_redemption_feed_updated_idx").on(
      t.updatedAt,
      t.id,
    ),
  }),
);

export type ShopDiscountCode = typeof shopDiscountCodes.$inferSelect;
export type ShopDiscountRedemption =
  typeof shopDiscountRedemptions.$inferSelect;
export type ShopDiscountRedeemCode =
  typeof shopDiscountRedeemCodes.$inferSelect;

/**
 * 0072: one row per discount applied to an order (the promotions engine
 * can apply several). Application order is `position`: product, order,
 * shipping. shop_orders.discount_id stays the primary discount.
 */
export const shopOrderDiscounts = sqliteTable(
  "shop_order_discounts",
  {
    id: text("id").primaryKey(),
    orderId: text("order_id").notNull(),
    discountId: text("discount_id").notNull(),
    redeemCodeId: text("redeem_code_id"),
    code: text("code").notNull(),
    title: text("title"),
    type: text("type").notNull(),
    discountClass: text("discount_class").notNull(),
    method: text("method").notNull(),
    valueJson: text("value_json"),
    amountSatang: integer("amount_satang").notNull(),
    shippingSatang: integer("shipping_satang").notNull().default(0),
    position: integer("position").notNull(),
    createdAt: text("created_at").notNull(),
  },
  (t) => ({
    orderDiscountIdx: uniqueIndex("shop_order_discounts_order_discount_idx").on(
      t.orderId,
      t.discountId,
    ),
  }),
);

/** 0072: per order line, per order discount. */
export const shopOrderItemDiscounts = sqliteTable(
  "shop_order_item_discounts",
  {
    orderItemId: text("order_item_id").notNull(),
    orderDiscountId: text("order_discount_id").notNull(),
    amountSatang: integer("amount_satang").notNull(),
  },
  (t) => ({
    pk: primaryKey({ columns: [t.orderItemId, t.orderDiscountId] }),
  }),
);
