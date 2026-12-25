import { dbErrorMessage } from "$lib/db-error";
/**
 * Order service — lifecycle management for orders.
 *
 * Flow:
 *   1. Customer starts checkout → cart flips to checkout_started,
 *      inventory reserved (in cart-service.ts).
 *   2. Customer selects payment method → order created (this service,
 *      status='pending'), Beam charge created, redirected to payment.
 *   3. Beam webhook fires → order status flips to 'paid', inventory
 *      committed via commitVariantSale(), receipt email sent.
 *   4. Admin fulfils → status='fulfilled'. Customer receives shipment.
 *   5. Admin marks delivered → status='delivered'.
 *   6. Admin issues refund → order_adjustments row + provider refund
 *      + status='refunded'.
 *
 * Order snapshots (title/sku/price on shop_order_items) ensure the
 * receipt survives variant deletion + product edits. Design-review
 * must-fix from #56.
 *
 * v3.14 (#109/#110/#113):
 *   - Order status is three orthogonal axes (financial / fulfillment /
 *     return). The legacy `status` column is DERIVED on every write
 *     via `deriveLegacyStatus()` so pre-Phase-C reads keep working.
 *   - Refund totals derive from the shop_order_adjustments ledger
 *     (append-only, idempotency-keyed) — never a mutated counter.
 *   - Lifecycle transitions emit domain events (order.created,
 *     order.paid, order.fulfilled, order.delivered, order.cancelled,
 *     order.refunded) through an injected emitter — routes wire it to
 *     the core webhook dispatcher; tests stub it.
 *
 * v3.16 (Phase C — C1/C2/C10):
 *   - Every transition also appends a shop_order_events timeline row
 *     (best-effort — a timeline write must never fail the order write).
 *     Admin free-text notes land in the same table (kind='note').
 *   - markFulfilled() records a shop_fulfillments row (carrier +
 *     tracking) and carries the tracking data in the order.fulfilled
 *     event payload.
 *   - Returns v1: shop_returns rows walk
 *     requested → approved → received → refunded (rejected from
 *     requested/approved) and drive the return_status axis (#109).
 *     The refund money itself still goes through recordRefund()'s
 *     ledger — the return state machine never touches satang.
 */
import { parseOrderAttribution } from "$lib/server/analytics/attribution";
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  shopProductLocalizations,
  shopProducts,
  shopProductVariants,
} from "./schema";
import {
  shopCarts,
  shopCartItems,
  shopInventoryReservations,
  shopOrders,
  shopOrderItems,
  shopOrderAdjustments,
  shopPaymentTransactions,
  type ShopOrder,
  type ShopOrderItem,
} from "./schema-cart";
import {
  shopFulfillments,
  shopOrderEvents,
  shopReturns,
  type OrderEventKind,
  type ReturnState,
  type ShopFulfillment,
  type ShopOrderEvent,
  type ShopReturn,
} from "./schema-operations";
import { deductVariantOnHand, restoreVariantOnHand } from "./inventory";
import {
  connectorDiscountUses,
  finalizeRedemption,
  releaseRedemption,
  reserveRedemption,
} from "./discount-service";
import { shopOrderDiscounts, shopOrderItemDiscounts } from "./schema-discount";
import type { OrderDiscountInput } from "./pricing";
import { CartError } from "./cart-service";
import { sweepCentralCommits } from "./central-jobs";
// Bundle-aware commit/release (#165). A bundle order line carries the
// BUNDLE's variant id; the components are what actually move, so both
// the pay-commit and the cancel-release fan out through bundles.ts.
// `restoreVariantOnHand` deliberately stays the plain one: it serves
// external (POS) orders, which never reserved and never route through
// the web shop's bundle catalogue.
import {
  commitVariantSaleWithComponents,
  expandVariantForInventory,
  releaseVariantWithComponents,
} from "./bundles";
import { ShopValidationError } from "./service";
import {
  openAttemptStatements,
  settleStatements,
  type ManualPaymentInput,
} from "./payment-ledger";
import { allocateDiscount } from "./totals";

/**
 * The discount chosen at checkout could not be claimed when the order
 * was created — its last use went to a concurrent checkout (0038). The
 * caller releases the checkout and lets the customer retry; the retry
 * prices without the code.
 */
/**
 * §7: a cross-channel code could not be reserved centrally.
 * `unreachable`: timeout, network, 5xx or not configured (fail closed).
 * `code_used`: the use is gone on another channel. `code_reserved`: held
 * by an order in flight (try again shortly). `rejected`: any other
 * refusal about the code.
 */
export class CentralReserveError extends Error {
  constructor(
    readonly kind: "unreachable" | "code_used" | "code_reserved" | "rejected",
    readonly code: string,
    readonly detail: string,
  ) {
    super(`Central reservation for ${code} failed (${kind}): ${detail}`);
    this.name = "CentralReserveError";
  }
}

export class DiscountUnavailableError extends ShopValidationError {
  constructor(readonly discountId: string) {
    super("This discount code has reached its redemption limit", "discount");
    this.name = "DiscountUnavailableError";
  }
}
import { carrierLabel } from "./carriers";
import { formatSatang, type Satang } from "./money";

// ─── Types ──────────────────────────────────────────────────

/**
 * The name an order line is sold under: "Product — Variant", or just
 * the product when the variant is the implicit "Default" one. Falls back
 * to the variant title, then "Default", when no product name is known.
 */
export function orderLineTitle(
  productName: string | null | undefined,
  variantTitle: string | null | undefined,
): string {
  const product = productName?.trim() ?? "";
  const variant = variantTitle?.trim() ?? "";
  const hasVariant = variant !== "" && variant.toLowerCase() !== "default";
  if (product && hasVariant) return `${product} — ${variant}`;
  if (product) return product;
  return variant || "Default";
}

export type OrderFinancialStatus =
  "pending" | "paid" | "partially_refunded" | "refunded" | "cancelled";

/**
 * Whether money was ever taken on this order, so a refund can apply.
 * A pending order was never paid; a cancelled order counts only if it
 * was paid before it was cancelled (markCancelled also cancels paid
 * orders). Recording a refund on an unpaid order would flip it to
 * `partially_refunded`/`refunded` — a state that also blocks a later
 * genuine payment, since markPaid only settles `pending` orders.
 */
export function orderHasBeenPaid(order: {
  financialStatus: string;
  paidAt: string | null;
}): boolean {
  if (order.financialStatus === "pending") return false;
  if (order.financialStatus === "cancelled") return order.paidAt !== null;
  return true;
}

export type OrderFulfillmentStatus = "unfulfilled" | "fulfilled" | "delivered";

export type OrderReturnStatus =
  null | "requested" | "approved" | "received" | "resolved";

/**
 * Emitter for shop domain events (#113). The service never imports the
 * webhook dispatcher directly — routes inject one wired to
 * `dispatchEvent(locals.content, ...)`; tests inject a recorder.
 * Best-effort by contract: implementations must never throw into the
 * order write path (the service also guards with try/catch).
 */
export type OrderEventEmitter = (
  event: string,
  payload: Record<string, unknown>,
) => void;

export type OrderAddress = {
  name: string;
  line1: string;
  line2?: string | null;
  city: string;
  region?: string | null;
  postalCode: string;
  countryCode: string; // ISO-3166 alpha-2
  phone?: string | null;
  // ── Tax-entity fields (#171) ──────────────────────────────
  // Optional because most orders are plain consumer sales. Present when
  // the buyer requests a tax invoice: Thailand's ใบกำกับภาษี needs the
  // registered entity name, the 13-digit tax ID and (for VAT-registered
  // branches) a branch code; an EU VAT number or Brazilian CNPJ fits the
  // same three slots. Stored with the order's billing_address_json — the
  // column is already JSON text, so no migration was needed, just this
  // type and the validator's field lists.
  /** Registered entity name, when it differs from the buyer's name. */
  entityName?: string | null;
  /** Tax registration number — TIN, VAT id, CNPJ, etc. */
  taxId?: string | null;
  /** Branch/establishment code, where the tax regime requires one. */
  branchCode?: string | null;
};

export type CentralClaim = {
  discountId: string;
  code: string;
  redeemCodeId: string | null;
  amountSatang: number;
};

export type CreateOrderFromCartInput = {
  cartId: string;
  email: string;
  providerName: string;
  /** PR 7: the COD fee already included in `shippingSatang`. */
  codFeeSatang?: number;
  shippingAddress?: OrderAddress | null;
  billingAddress?: OrderAddress | null;
  shippingSatang?: number;
  taxSatang?: number;
  /**
   * D5 (0028): VAT already contained in the total in prices-inclusive
   * mode (computeTotals.taxIncludedSatang) — informational, never part
   * of the total formula. Defaults to 0.
   */
  taxIncludedSatang?: number;
  /** D5 (0028): tax-config snapshot at checkout. Defaults 'exclusive'. */
  taxMode?: "exclusive" | "inclusive";
  discountSatang?: number;
  /**
   * True when the discount is a free-shipping code. The discount then
   * belongs to the SHIPPING charge, not the goods — allocating it across
   * goods lines would understate their refundable value and under-refund
   * returns on free-shipping orders (totals.ts makes the same split).
   */
  discountIsFreeShipping?: boolean;
  discountCodeSnapshot?: string | null;
  /**
   * 0038: id of the discount applied. When set (and discountSatang > 0)
   * one use is RESERVED atomically against the code's caps before the
   * order row is written; a full code throws DiscountUnavailableError.
   */
  discountId?: string | null;
  /**
   * 0052: the redeem code typed for that discount (null for automatic
   * discounts). The reservation then also enforces the code's own usage
   * limit, expiry and customer binding in the same atomic statement.
   */
  discountRedeemCodeId?: string | null;
  /** 0052: checkout phone, for phone-bound codes and per-customer caps. */
  userPhone?: string | null;
  /**
   * Promotions engine (0072): every discount applied, from
   * `orderDiscountsFrom(priceCart(...))`. When set it replaces
   * discountId / discountRedeemCodeId / discountIsFreeShipping: each
   * discount is reserved atomically (any full one aborts the order and
   * releases the others), its per-line allocations are written as they
   * are, and `discountSatang` must equal their sum.
   */
  discounts?: OrderDiscountInput[];
  /**
   * The signed-in customer placing the order, from the request — NOT
   * from the cart, which may still be bound to whoever used the browser
   * before. `undefined` falls back to the cart's user (legacy callers);
   * `null` means a guest checkout.
   */
  userId?: string | null;
  // Sales channel — defaults to 'online_store'. Phase E adds
  // 'tonbab_pos' / 'marketplace' callers.
  channel?: string;
  /**
   * Promotions contract §7: reserve each `redemption_scope: "global"`
   * code with the central system (Tonbab) after the local reservations
   * and before the order is written. Throwing refuses the order: the
   * local reservations are released and the error is re-thrown. The
   * hook records the reservation on the redemption rows itself.
   */
  centralReserve?: (input: {
    orderId: string;
    cartId: string;
    /** The payment provider: a COD order stays unpaid much longer. */
    providerName: string;
    email: string;
    phone: string | null;
    claims: CentralClaim[];
  }) => Promise<void>;
};

/**
 * #160 Phase E — an order pushed in by an external system (Tonbab POS).
 * Items are pre-resolved to variants by the sync layer (SKU matching
 * lives there); totals are taken AS SUPPLIED — the external system is
 * authoritative for its own sales and we never recompute them.
 */
export type CreateExternalOrderInput = {
  externalSource: string;
  externalId: string;
  email: string;
  channel: string;
  /** POS sales usually arrive already paid. */
  paid: boolean;
  /** When the sale happened at the origin; defaults to now. */
  placedAt?: string | null;
  items: Array<{
    variantId: string;
    quantity: number;
    titleSnapshot: string;
    skuSnapshot: string | null;
    priceSnapshotSatang: number;
  }>;
  subtotalSatang: number;
  shippingSatang?: number;
  taxSatang?: number;
  discountSatang?: number;
  totalSatang: number;
};

export type OrderWithItems = ShopOrder & {
  items: ShopOrderItem[];
  adjustments: Array<{
    id: string;
    kind: string;
    amountSatang: number;
    reason: string | null;
    createdAt: string;
  }>;
};

// ─── Legacy status derivation (#109) ────────────────────────

/**
 * Collapse the (financial, fulfillment) axes back into the legacy
 * single-axis `status`. Pure — the legacy column is written from this
 * on every transition and NEVER written directly, so pre-Phase-C
 * reads (funnel pages, admin lists, status endpoint) stay consistent.
 *
 * Mapping (inverse of migration 0025's backfill):
 *   cancelled/*                    → cancelled
 *   refunded/*                     → refunded
 *   pending/*                      → pending
 *   paid|partially_refunded × unfulfilled → paid
 *   paid|partially_refunded × fulfilled   → fulfilled
 *   paid|partially_refunded × delivered   → delivered
 * (Legacy has no partial-refund notion — a partially refunded order
 * keeps presenting its fulfillment progress, matching pre-#110
 * behavior where partial refunds never touched `status`.)
 */
/**
 * Deterministic line-item id for EXTERNALLY-pushed orders (#160 Phase
 * E; audit C1/C2 fix). Derived from (orderId, lineIndex) so replaying
 * the same receipt payload re-derives the same primary keys: a repair
 * of a partially-written order inserts only the rows that are missing,
 * and two concurrent deliveries of the same push cannot double the
 * lines. Native (cart-derived) orders keep nanoid() ids — they are
 * written in one statement and have no replay path.
 */
export function externalOrderItemId(
  orderId: string,
  lineIndex: number,
): string {
  return `ext:${orderId}:${lineIndex}`;
}

export function deriveLegacyStatus(
  financial: OrderFinancialStatus,
  fulfillment: OrderFulfillmentStatus,
): ShopOrder["status"] {
  switch (financial) {
    case "cancelled":
      return "cancelled";
    case "refunded":
      return "refunded";
    case "pending":
      return "pending";
    case "paid":
    case "partially_refunded":
      switch (fulfillment) {
        case "delivered":
          return "delivered";
        case "fulfilled":
          return "fulfilled";
        default:
          return "paid";
      }
  }
}

// ─── Order-number generation ────────────────────────────────

/**
 * Generate a human-readable order number `KHP-YYYY-NNNNN`.
 *
 * Uses `MAX(order_number)` + parse-sequence-suffix + increment, not
 * `COUNT(*)` — which was buggy under concurrent creates because two
 * writers could both read count=N before either committed, and both
 * try to insert `KHP-YYYY-(N+1)`. The MAX approach still races (two
 * writers both see same max), but the UNIQUE constraint on
 * `shop_orders.order_number` + the caller's retry loop breaks the
 * tie deterministically: the losing writer re-reads the fresh MAX
 * (which now includes the winner's row), gets a strictly higher
 * suffix, and succeeds.
 *
 * For high volume (>1 order/sec sustained), replace with a sequence
 * row updated via `UPDATE ... RETURNING new_value`. Small-shop scale
 * is well-served by this.
 */
async function nextOrderNumber(d1: D1Database, now: Date): Promise<string> {
  const year = now.getUTCFullYear();
  const prefix = `KHP-${year}-`;
  const db = drizzle(d1);
  const rows = await db
    .select({ maxNumber: sql<string | null>`MAX(order_number)` })
    .from(shopOrders)
    .where(sql`${shopOrders.orderNumber} LIKE ${prefix + "%"}`)
    .all();
  const maxNumber = rows[0]?.maxNumber ?? null;
  let nextSeq = 1;
  if (maxNumber) {
    // Parse "KHP-YYYY-NNNNN" → NNNNN
    const suffix = maxNumber.slice(prefix.length);
    const parsed = Number.parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed >= 1) {
      nextSeq = parsed + 1;
    }
  }
  return `${prefix}${String(nextSeq).padStart(5, "0")}`;
}

// ─── Pending-order expiry ───────────────────────────────────

/**
 * Default for expireStalePendingOrders: an unpaid order with no activity
 * for 48 hours is cancelled. Longer than the longest-lived charge the
 * engine mints (a Stripe Checkout Session, payable for 24 hours).
 * Deployments override it with SHOP_PENDING_ORDER_EXPIRY_HOURS
 * (see pendingOrderExpiryMs); 0 disables expiry.
 */
export const PENDING_ORDER_EXPIRY_MS = 48 * 60 * 60 * 1000;

/** Parse SHOP_PENDING_ORDER_EXPIRY_HOURS; invalid → the default. */
export function pendingOrderExpiryMs(raw: string | undefined | null): number {
  if (raw === undefined || raw === null || raw.trim() === "") {
    return PENDING_ORDER_EXPIRY_MS;
  }
  const hours = Number(raw);
  if (!Number.isFinite(hours) || hours < 0) return PENDING_ORDER_EXPIRY_MS;
  return Math.round(hours * 60 * 60 * 1000);
}

// ─── Service ────────────────────────────────────────────────

export class OrderService {
  private db: ReturnType<typeof drizzle>;
  private emitEvent: OrderEventEmitter | null;

  constructor(
    private readonly d1: D1Database,
    opts: { emitEvent?: OrderEventEmitter } = {},
  ) {
    this.db = drizzle(d1);
    this.emitEvent = opts.emitEvent ?? null;
  }

  private nowIso() {
    return new Date().toISOString();
  }

  /**
   * Fire a domain event through the injected emitter. Best-effort by
   * design — an event failure must never fail the order write that
   * triggered it (#113: dispatcher is already fire-and-forget; this
   * catch covers a throwing emitter implementation).
   */
  private emit(event: string, payload: Record<string, unknown>): void {
    if (!this.emitEvent) return;
    try {
      this.emitEvent(event, payload);
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[shop.order] event emitter failed for '${event}':`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
  }

  /**
   * 0071: discount.reserved / .redeemed / .released for the uses a
   * connector must hear about (connector-managed codes with a usage
   * limit; see connectorDiscountUses). Best-effort like emit().
   */
  private async emitDiscountUses(
    event: "discount.reserved" | "discount.redeemed" | "discount.released",
    orderId: string,
    released?: Awaited<ReturnType<typeof releaseRedemption>>,
    reason?: "cancelled" | "expired",
  ): Promise<void> {
    if (!this.emitEvent) return;
    try {
      const uses = await connectorDiscountUses(this.d1, orderId, released);
      for (const u of uses) {
        const { amount_satang, ...rest } = u;
        this.emit(event, {
          ...rest,
          ...(event === "discount.redeemed" ? { amount_satang } : {}),
          ...(event === "discount.released"
            ? { reason: reason ?? "cancelled" }
            : {}),
        });
      }
    } catch (err) {
      console.error(
        `[shop.order] discount events for ${orderId} failed:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
  }

  /**
   * Append a timeline row (C2). Best-effort by design — the timeline
   * is an operational convenience, and a failed audit write must never
   * fail the money/lifecycle write that triggered it (same contract as
   * emit()).
   */
  private async logEvent(input: {
    orderId: string;
    kind: OrderEventKind;
    message?: string | null;
    actorEmail?: string | null;
    at?: string;
  }): Promise<void> {
    try {
      await this.db.insert(shopOrderEvents).values({
        id: nanoid(),
        orderId: input.orderId,
        kind: input.kind,
        message: input.message ?? null,
        actorEmail: input.actorEmail ?? null,
        createdAt: input.at ?? this.nowIso(),
      });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.error(
        `[shop.order] timeline write failed for '${input.kind}' on ${input.orderId}:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }
  }

  /**
   * Canonical event payload (#113): order identity, the three status
   * axes + derived legacy status, totals, channel. Deliberately NO
   * customer PII — core article events carry only {id, slug}, and the
   * order events match that convention (no email, no addresses).
   */
  private eventPayload(order: ShopOrder): Record<string, unknown> {
    return {
      orderId: order.id,
      orderNumber: order.orderNumber,
      channel: order.channel,
      status: order.status,
      financialStatus: order.financialStatus,
      fulfillmentStatus: order.fulfillmentStatus,
      returnStatus: order.returnStatus,
      subtotalSatang: order.subtotalSatang,
      shippingSatang: order.shippingSatang,
      taxSatang: order.taxSatang,
      discountSatang: order.discountSatang,
      totalSatang: order.totalSatang,
      currency: "THB",
    };
  }

  /**
   * Create a pending order from a cart that's already in
   * `checkout_started` state (inventory reserved). This does NOT
   * charge the payment provider — the caller passes the charge id
   * once the provider returns it.
   *
   * Returns the order id. Cart is not yet flipped to `ordered` —
   * that happens on payment success in `markPaid()`.
   */
  async createFromCart(
    input: CreateOrderFromCartInput,
  ): Promise<{ orderId: string; orderNumber: string }> {
    const cart = await this.db
      .select()
      .from(shopCarts)
      .where(eq(shopCarts.id, input.cartId))
      .limit(1)
      .get();
    if (!cart) throw new ShopValidationError("Cart not found", "cartId");
    if (cart.status !== "checkout_started") {
      throw new ShopValidationError(
        `Cart must be in checkout_started state (found: ${cart.status})`,
        "cart.status",
      );
    }

    const items = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, cart.id))
      .all();
    if (items.length === 0) {
      throw new ShopValidationError("Cart has no items", "cart");
    }

    // Snapshot variant details for the order line items.
    const variantIds = items.map((i) => i.variantId);
    const variants = await this.db
      .select()
      .from(shopProductVariants)
      .where(inArray(shopProductVariants.id, variantIds))
      .all();
    const variantById = new Map(variants.map((v) => [v.id, v]));

    // Product names for the line snapshot. The variant's own title is
    // "Default" for single-variant products, so on its own it made
    // receipts, operator emails and order pages read "Default". Same
    // name source as the cart: the English title, then the slug.
    const productIds = [...new Set(variants.map((v) => v.productId))];
    const productRows = productIds.length
      ? await this.db
          .select({ id: shopProducts.id, slug: shopProducts.slug })
          .from(shopProducts)
          .where(inArray(shopProducts.id, productIds))
          .all()
      : [];
    const productTitleRows = productIds.length
      ? await this.db
          .select({
            productId: shopProductLocalizations.productId,
            title: shopProductLocalizations.title,
          })
          .from(shopProductLocalizations)
          .where(
            and(
              inArray(shopProductLocalizations.productId, productIds),
              eq(shopProductLocalizations.locale, "en"),
            ),
          )
          .all()
      : [];
    const productNameById = new Map<string, string>(
      productRows.map((p) => [p.id, p.slug]),
    );
    for (const row of productTitleRows) {
      if (row.title.trim())
        productNameById.set(row.productId, row.title.trim());
    }

    // The order is charged at the CURRENT price. checkout/start refreshes
    // stale cart snapshots (and asks the customer to confirm) before it
    // gets here; this re-check is the last line of defence so an order
    // can never be written at a price the catalogue no longer has.
    for (const item of items) {
      const variant = variantById.get(item.variantId);
      if (!variant) {
        throw new ShopValidationError(
          `Variant ${item.variantId} no longer exists`,
          "variantId",
        );
      }
      if (variant.priceSatang !== item.priceSatangAtAdd) {
        throw new CartError(
          "A price in your cart has changed — review the new total",
          "PRICE_CHANGED",
          item.id,
        );
      }
    }

    const subtotalSatang = items.reduce(
      (sum, item) => sum + item.priceSatangAtAdd * item.quantity,
      0,
    );
    const shippingSatang = input.shippingSatang ?? 0;
    const taxSatang = input.taxSatang ?? 0;
    const engineDiscounts = input.discounts?.length ? input.discounts : null;
    // One entry per promotion: a second claim for the same discount would
    // replay the first reservation (same discount_id + order_id) and then
    // collide on shop_order_discounts. The engine never sends this; refuse
    // before anything is written.
    if (engineDiscounts) {
      const ids = engineDiscounts.map((d) => d.discountId);
      if (new Set(ids).size !== ids.length) {
        throw new ShopValidationError(
          "A promotion appears twice in the order's discounts",
          "discounts",
        );
      }
    }
    const discountSatang = engineDiscounts
      ? engineDiscounts.reduce((sum, d) => sum + d.amountSatang, 0)
      : (input.discountSatang ?? 0);
    if (
      engineDiscounts &&
      input.discountSatang != null &&
      input.discountSatang !== discountSatang
    ) {
      throw new ShopValidationError(
        `discountSatang ${input.discountSatang} != Σ discounts ${discountSatang}`,
        "discountSatang",
      );
    }
    const shippingDiscountSatang = engineDiscounts
      ? engineDiscounts.reduce((sum, d) => sum + d.shippingSatang, 0)
      : input.discountIsFreeShipping
        ? discountSatang
        : 0;
    const totalSatang = Math.max(
      0,
      subtotalSatang + shippingSatang + taxSatang - discountSatang,
    );

    const now = new Date();
    const nowIso = now.toISOString();
    const orderId = nanoid();
    const userId = input.userId === undefined ? cart.userId : input.userId;

    // 0038: claim the discount use BEFORE the order exists, in one
    // statement that also checks the caps (reserveRedemption). A
    // zero-value discount (free shipping on a free-shipping cart) takes
    // nothing and is not counted — the same rule the payment path used.
    // Promotions engine: every discount with money off is reserved; the
    // primary one (first typed code, else the largest) goes on the order
    // row for the v1 readers.
    const claims = engineDiscounts
      ? engineDiscounts
          .filter((d) => d.amountSatang > 0)
          .map((d) => ({
            discountId: d.discountId,
            redeemCodeId: d.redeemCodeId,
            amountSatang: d.amountSatang,
          }))
      : input.discountId && discountSatang > 0
        ? [
            {
              discountId: input.discountId,
              redeemCodeId: input.discountRedeemCodeId ?? null,
              amountSatang: discountSatang,
            },
          ]
        : [];
    const primary = engineDiscounts
      ? (engineDiscounts.find(
          (d) => d.method === "code" && d.amountSatang > 0,
        ) ??
        [...engineDiscounts]
          .filter((d) => d.amountSatang > 0)
          .sort((a, b) => b.amountSatang - a.amountSatang)[0] ??
        null)
      : null;
    const discountId = engineDiscounts
      ? (primary?.discountId ?? null)
      : (claims[0]?.discountId ?? null);
    for (const claim of claims) {
      const claimed = await reserveRedemption(this.d1, {
        discountId: claim.discountId,
        orderId,
        userId,
        userEmail: input.email,
        userPhone: input.userPhone ?? null,
        redeemCodeId: claim.redeemCodeId,
        amountSatang: claim.amountSatang,
      });
      if (!claimed) {
        if (claims.length > 1) {
          try {
            await releaseRedemption(this.d1, orderId);
          } catch {
            /* best-effort */
          }
        }
        throw new DiscountUnavailableError(claim.discountId);
      }
    }
    const centralClaims: CentralClaim[] = (engineDiscounts ?? [])
      .filter(
        (d) =>
          d.redemptionScope === "global" &&
          d.method === "code" &&
          d.amountSatang > 0,
      )
      .map((d) => ({
        discountId: d.discountId,
        code: d.code,
        redeemCodeId: d.redeemCodeId,
        amountSatang: d.amountSatang,
      }));
    if (centralClaims.length > 0) {
      if (!input.centralReserve) {
        // A cross-channel code can't be checked here: refuse it (fail
        // closed) rather than let it be used twice.
        await releaseRedemption(this.d1, orderId).catch(() => {});
        throw new CentralReserveError(
          "unreachable",
          centralClaims[0].code,
          "no central reservation configured",
        );
      }
      try {
        await input.centralReserve({
          orderId,
          cartId: cart.id,
          providerName: input.providerName,
          email: input.email,
          phone: input.userPhone ?? null,
          claims: centralClaims,
        });
      } catch (err) {
        await releaseRedemption(this.d1, orderId).catch(() => {});
        throw err;
      }
    }
    const discountCodeSnapshot =
      input.discountCodeSnapshot ?? primary?.code ?? null;
    const releaseClaim = async () => {
      if (claims.length === 0) return;
      try {
        await releaseRedemption(this.d1, orderId);
      } catch {
        /* best-effort: an orphan reservation only over-counts one use */
      }
    };

    // Race-tolerant order number generation.
    let orderNumber = await nextOrderNumber(this.d1, now);
    let attempts = 0;
    while (attempts < 5) {
      try {
        await this.db.insert(shopOrders).values({
          id: orderId,
          orderNumber,
          userId,
          email: input.email,
          // Legacy axis derived; the three real axes start at their
          // zero states (#109).
          status: deriveLegacyStatus("pending", "unfulfilled"),
          financialStatus: "pending",
          fulfillmentStatus: "unfulfilled",
          returnStatus: null,
          channel: input.channel ?? "online_store",
          providerName: input.providerName,
          providerChargeId: null,
          subtotalSatang,
          shippingSatang,
          taxSatang,
          taxIncludedSatang: input.taxIncludedSatang ?? 0,
          taxMode: input.taxMode ?? "exclusive",
          codFeeSatang: input.codFeeSatang ?? 0,
          discountSatang,
          shippingDiscountSatang,
          totalSatang,
          shippingAddressJson: input.shippingAddress
            ? JSON.stringify(input.shippingAddress)
            : null,
          billingAddressJson: input.billingAddress
            ? JSON.stringify(input.billingAddress)
            : null,
          discountCodeSnapshot,
          cartId: cart.id,
          discountId,
          // 0053: the cart's consent-gated attribution, frozen with the
          // discount code actually applied.
          attributionJson: snapshotAttribution(
            cart.attributionJson,
            discountCodeSnapshot,
          ),
          createdAt: nowIso,
          updatedAt: nowIso,
          paidAt: null,
          fulfilledAt: null,
          deliveredAt: null,
          refundedAt: null,
          cancelledAt: null,
        });
        break;
      } catch (err) {
        const msg = dbErrorMessage(err);
        if (msg.includes("UNIQUE") && msg.includes("order_number")) {
          attempts++;
          orderNumber = await nextOrderNumber(this.d1, now);
          continue;
        }
        await releaseClaim();
        // 0038: UNIQUE(cart_id) — this cart already became an order (a
        // concurrent or repeated checkout). Never a second order.
        if (msg.includes("UNIQUE") && msg.includes("cart_id")) {
          throw new CartError(
            "This cart has already been checked out",
            "CART_LOCKED",
          );
        }
        throw err;
      }
    }
    if (attempts >= 5) {
      await releaseClaim();
      throw new ShopValidationError(
        "Could not allocate a unique order number after 5 attempts",
        "orderNumber",
      );
    }

    // Insert order items (snapshot title/sku/price at this moment).
    // #108/B6: allocate the order-level goods discount across lines
    // (largest-remainder over line subtotals — same pure function the
    // totals engine uses, so Σ line allocations === the goods portion
    // of discount_satang exactly). Refund/return math reads the
    // allocated amount, never the raw line price.
    const engineAllocations = new Map<string, number>();
    for (const d of engineDiscounts ?? [])
      for (const a of d.allocations)
        engineAllocations.set(
          a.cartItemId,
          (engineAllocations.get(a.cartItemId) ?? 0) + a.satang,
        );
    const allocations = engineDiscounts
      ? engineAllocations
      : new Map(
          allocateDiscount(
            items.map((item) => ({
              id: item.id,
              amountSatang: item.priceSatangAtAdd * item.quantity,
            })),
            // Free-shipping discounts belong to the shipping charge — goods
            // lines get zero allocation, mirroring computeTotals' split.
            input.discountIsFreeShipping ? 0 : discountSatang,
          ).map((a) => [a.id, a.discountAllocatedSatang]),
        );
    const orderItemRows = items.map((item) => {
      // Existence was checked above, before anything was written.
      const variant = variantById.get(item.variantId)!;
      const lineSubtotal = item.priceSatangAtAdd * item.quantity;
      return {
        id: nanoid(),
        orderId,
        variantId: item.variantId,
        quantity: item.quantity,
        titleSnapshot: orderLineTitle(
          productNameById.get(variant.productId),
          variant.titleCached,
        ),
        skuSnapshot: variant.sku,
        priceSnapshotSatang: item.priceSatangAtAdd,
        lineSubtotalSatang: lineSubtotal,
        lineTaxSatang: 0, // Per-line tax computation ships with the tax service (3f-h).
        discountAllocatedSatang: allocations.get(item.id) ?? 0,
        isGift: Boolean(item.isGift),
        giftDiscountId: item.giftDiscountId ?? null,
      };
    });
    // From here the order row exists. D1 has no transaction, so if a
    // later insert fails, undo the partial order (rows, then the claim):
    // the caller reopens the cart, which must not be owned by a pending
    // order it can't see.
    try {
      await this.insertOrderLines(
        orderId,
        nowIso,
        items,
        orderItemRows,
        engineDiscounts,
      );
    } catch (err) {
      await this.discardPartialOrder(orderId);
      await releaseClaim();
      throw err;
    }

    const created = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, orderId))
      .limit(1)
      .get();
    if (created) this.emit("order.created", this.eventPayload(created));
    if (discountId) await this.emitDiscountUses("discount.reserved", orderId);
    await this.logEvent({
      orderId,
      kind: "created",
      message: `Order ${orderNumber} created (${formatSatang(totalSatang as Satang)})`,
      at: nowIso,
    });

    return { orderId, orderNumber };
  }

  /** Items, discounts and per-line allocations of a new order. */
  private async insertOrderLines(
    orderId: string,
    nowIso: string,
    items: { id: string }[],
    orderItemRows: (typeof shopOrderItems.$inferInsert & { id: string })[],
    engineDiscounts: OrderDiscountInput[] | null,
  ): Promise<void> {
    await this.db.insert(shopOrderItems).values(orderItemRows);
    if (engineDiscounts) {
      const orderItemIdByCartItem = new Map(
        items.map((item, i) => [item.id, orderItemRows[i].id]),
      );
      const discountRows = engineDiscounts.map((d, position) => ({
        id: nanoid(),
        orderId,
        discountId: d.discountId,
        redeemCodeId: d.redeemCodeId,
        code: d.code,
        title: d.title,
        type: d.type,
        discountClass: d.discountClass,
        method: d.method,
        valueJson: d.valueJson,
        amountSatang: d.amountSatang,
        shippingSatang: d.shippingSatang,
        position,
        createdAt: nowIso,
      }));
      await this.db.insert(shopOrderDiscounts).values(discountRows);
      const itemRows = engineDiscounts.flatMap((d, i) =>
        d.allocations
          .filter((a) => orderItemIdByCartItem.has(a.cartItemId))
          .map((a) => ({
            orderItemId: orderItemIdByCartItem.get(a.cartItemId)!,
            orderDiscountId: discountRows[i].id,
            amountSatang: a.satang,
          })),
      );
      // D1 caps bound parameters per statement: insert in chunks.
      for (let k = 0; k < itemRows.length; k += 25)
        await this.db
          .insert(shopOrderItemDiscounts)
          .values(itemRows.slice(k, k + 25));
    }
  }

  /** Delete what createFromCart wrote for an order it couldn't finish. */
  private async discardPartialOrder(orderId: string): Promise<void> {
    for (const q of [
      `DELETE FROM shop_order_item_discounts WHERE order_discount_id IN
         (SELECT id FROM shop_order_discounts WHERE order_id = ?1)`,
      `DELETE FROM shop_order_discounts WHERE order_id = ?1`,
      `DELETE FROM shop_order_items WHERE order_id = ?1`,
      `DELETE FROM shop_orders WHERE id = ?1`,
    ]) {
      try {
        await this.d1.prepare(q).bind(orderId).run();
      } catch (e) {
        console.warn(
          "[shop.order] discardPartialOrder:",
          e instanceof Error ? e.message : e,
        );
      }
    }
  }

  /** Locate an order by its external identity (#160 Phase E). */
  async getOrderByExternal(
    source: string,
    externalId: string,
  ): Promise<ShopOrder | null> {
    const row = await this.db
      .select()
      .from(shopOrders)
      .where(
        and(
          eq(shopOrders.externalSource, source),
          eq(shopOrders.externalId, externalId),
        ),
      )
      .limit(1)
      .get();
    return row ?? null;
  }

  /**
   * Create an order pushed in by an external system (#160 Phase E —
   * Tonbab POS sync). Differences from createFromCart, all deliberate:
   *
   *   - **No cart, no reservations.** The sale already happened at the
   *     origin; there is nothing to reserve or commit. Inventory
   *     bookkeeping is the CALLER's job (deductVariantOnHand — on-hand
   *     only, since POS stock was never reserved).
   *   - **Totals as supplied.** The external system is authoritative
   *     for its own sales — we never recompute, re-tax or re-allocate
   *     its numbers. Per-line discount allocation is likewise not
   *     derived (discountAllocatedSatang = 0): refund math for POS
   *     orders belongs to the POS.
   *   - **NO order.created emission — echo-loop guard.** These orders
   *     originate FROM the external system; echoing order.created back
   *     out through the webhook dispatcher would make Tonbab re-import
   *     its own sale. Later lifecycle events (paid/fulfilled/...) DO
   *     emit, carrying `channel` in the payload so Tonbab self-filters.
   *   - **Idempotent on (externalSource, externalId).** A replay
   *     returns the existing order (`replayed: true`) instead of
   *     duplicating; the 0030 partial UNIQUE index backstops races.
   *     A replay against a PARTIALLY created order (header row
   *     committed, the chunked items insert died part-way — D1 has no
   *     cross-statement transaction here) repairs whichever item rows
   *     are missing and reports `repaired: true` so the caller runs
   *     its inventory bookkeeping exactly once. "Partial" is decided
   *     by comparing the persisted row count against the payload's
   *     item count, and repair is claimed via a header CAS so that
   *     concurrent replays cannot both deduct inventory.
   */
  async createExternalOrder(input: CreateExternalOrderInput): Promise<{
    orderId: string;
    orderNumber: string;
    replayed: boolean;
    /** Replay found the order without items and re-inserted them. */
    repaired: boolean;
  }> {
    if (input.items.length === 0) {
      throw new ShopValidationError("External order has no items", "items");
    }

    const existing = await this.getOrderByExternal(
      input.externalSource,
      input.externalId,
    );
    if (existing) return this.replayExternalOrder(existing, input);

    const now = new Date();
    const nowIso = now.toISOString();
    const placedAt = input.placedAt ?? nowIso;
    const orderId = nanoid();
    const financialStatus: OrderFinancialStatus = input.paid
      ? "paid"
      : "pending";

    let orderNumber = await nextOrderNumber(this.d1, now);
    let attempts = 0;
    while (attempts < 5) {
      try {
        const orderInsert = this.db.insert(shopOrders).values({
          id: orderId,
          orderNumber,
          userId: null,
          email: input.email,
          status: deriveLegacyStatus(financialStatus, "unfulfilled"),
          financialStatus,
          fulfillmentStatus: "unfulfilled",
          returnStatus: null,
          channel: input.channel,
          providerName: null,
          providerChargeId: null,
          subtotalSatang: input.subtotalSatang,
          shippingSatang: input.shippingSatang ?? 0,
          taxSatang: input.taxSatang ?? 0,
          taxIncludedSatang: 0,
          taxMode: "exclusive",
          discountSatang: input.discountSatang ?? 0,
          totalSatang: input.totalSatang,
          shippingAddressJson: null,
          billingAddressJson: null,
          discountCodeSnapshot: null,
          createdAt: placedAt,
          updatedAt: nowIso,
          paidAt: input.paid ? placedAt : null,
          fulfilledAt: null,
          deliveredAt: null,
          refundedAt: null,
          cancelledAt: null,
          externalSource: input.externalSource,
          externalId: input.externalId,
        });
        // 0058: a sale paid at the origin gets its one succeeded ledger
        // row in the same batch (deterministic id: a replay can't add a
        // second). Unpaid imports get none until they are paid.
        if (input.paid) {
          await this.db.batch([
            orderInsert,
            this.db.insert(shopPaymentTransactions).values({
              id: `ptx_ext_${orderId}`,
              orderId,
              kind: "external",
              provider: "external",
              method: null,
              providerRef: null,
              providerChargeId: null,
              reference: `${input.externalSource}:${input.externalId}`,
              status: "succeeded",
              amountSatang: input.totalSatang,
              currency: "THB",
              createdAt: placedAt,
              processedAt: placedAt,
              updatedAt: nowIso,
            }),
          ]);
        } else {
          await orderInsert;
        }
        break;
      } catch (err) {
        const msg = dbErrorMessage(err);
        if (msg.includes("UNIQUE") && msg.includes("order_number")) {
          attempts++;
          orderNumber = await nextOrderNumber(this.d1, now);
          continue;
        }
        if (msg.includes("UNIQUE") && msg.includes("external")) {
          // Concurrent replay lost the race to the 0030 partial index —
          // resolve as a replay of whichever writer won.
          const winner = await this.getOrderByExternal(
            input.externalSource,
            input.externalId,
          );
          if (winner) return this.replayExternalOrder(winner, input);
        }
        throw err;
      }
    }
    if (attempts >= 5) {
      throw new ShopValidationError(
        "Could not allocate a unique order number after 5 attempts",
        "orderNumber",
      );
    }

    await this.insertExternalOrderItems(orderId, input.items);

    // Echo-loop guard: NO this.emit("order.created", ...) here — the
    // origin system already knows about its own order (see docblock).
    await this.logEvent({
      orderId,
      kind: "sync",
      message: `Imported from ${input.externalSource} (${input.externalId}, ${formatSatang(
        input.totalSatang as Satang,
      )}${input.paid ? ", paid" : ""})`,
      actorEmail: `${input.externalSource}-sync`,
      at: nowIso,
    });

    return { orderId, orderNumber, replayed: false, repaired: false };
  }

  /**
   * Insert external-order line items in chunks of ≤9 rows. Each row
   * binds 10 columns, so a single multi-row INSERT crosses D1's
   * 100-bind ceiling at 11+ items — a receipt-sized POS order. 9 rows
   * = 90 binds, matching the project's 90-headroom convention.
   *
   * Item ids are DETERMINISTIC — `ext:<orderId>:<lineIndex>` — not
   * nanoid(). That is the uniqueness mechanism for external orders
   * (audit C1/C2): a re-insert of the same payload collides on the
   * PRIMARY KEY instead of duplicating the line, so partial-write
   * repair and concurrent replays can never fan a 12-line receipt out
   * to 24 rows. A UNIQUE(order_id, variant_id) was rejected
   * deliberately: a POS receipt may legitimately scan the same SKU on
   * two lines at different counter prices, and 0031 enforces the
   * deterministic-id shape instead. Insert is OR IGNORE so a chunk
   * that partially landed before a crash replays cleanly.
   */
  private async insertExternalOrderItems(
    orderId: string,
    items: CreateExternalOrderInput["items"],
  ): Promise<void> {
    const CHUNK = 9;
    for (let i = 0; i < items.length; i += CHUNK) {
      await this.db
        .insert(shopOrderItems)
        .values(
          items.slice(i, i + CHUNK).map((item, offset) => ({
            id: externalOrderItemId(orderId, i + offset),
            orderId,
            variantId: item.variantId,
            quantity: item.quantity,
            titleSnapshot: item.titleSnapshot,
            skuSnapshot: item.skuSnapshot,
            priceSnapshotSatang: item.priceSnapshotSatang,
            lineSubtotalSatang: item.priceSnapshotSatang * item.quantity,
            lineTaxSatang: 0,
            // Deliberately 0 — see createExternalOrder docblock
            // (external totals are opaque).
            discountAllocatedSatang: 0,
          })),
        )
        .onConflictDoNothing();
    }
  }

  /**
   * Resolve a replayed external push against an existing order.
   *
   * The header insert and the items insert are separate D1 statements
   * (no transaction), and the items insert is itself CHUNKED — so a
   * crash between them leaves a PARTIAL order: anywhere from zero to
   * `items.length - 1` lines committed, with totals that describe the
   * whole receipt and no inventory ever deducted. Comparing the
   * persisted count against the count the payload expects (audit C1 —
   * the old `> 0` test only ever caught the zero-item case, so a
   * 12-line receipt that died after chunk 1 stayed permanently stuck
   * at 9 lines) is what detects that. Repair re-runs the insert; the
   * deterministic ids from `insertExternalOrderItems` mean already-
   * present lines are ignored and only the missing rows land.
   *
   * Repair is gated by a compare-and-swap on the order header (audit
   * C2), mirroring markPaid's `UPDATE ... WHERE`/`changes` idiom: two
   * concurrent deliveries of the same externalId both see the same
   * stale count, but only ONE wins the CAS and therefore only one
   * returns `repaired: true` — so the caller's inventory deduction
   * runs exactly once instead of twice.
   */
  private async replayExternalOrder(
    existing: ShopOrder,
    input: CreateExternalOrderInput,
  ): Promise<{
    orderId: string;
    orderNumber: string;
    replayed: boolean;
    repaired: boolean;
  }> {
    const itemCount = await this.db
      .select({ n: sql<number>`COUNT(*)` })
      .from(shopOrderItems)
      .where(eq(shopOrderItems.orderId, existing.id))
      .get();
    if ((itemCount?.n ?? 0) >= input.items.length) {
      // Fully-created order — plain idempotent replay, nothing changes.
      return {
        orderId: existing.id,
        orderNumber: existing.orderNumber,
        replayed: true,
        repaired: false,
      };
    }

    // CAS: claim the repair by stamping `updated_at`, guarded on the
    // value we read. Exactly one concurrent writer sees changes=1.
    const claim = await this.d1
      .prepare(
        `UPDATE shop_orders SET updated_at = ?1
         WHERE id = ?2 AND updated_at = ?3`,
      )
      .bind(this.nowIso(), existing.id, existing.updatedAt)
      .run();
    if (((claim.meta as { changes?: number })?.changes ?? 0) === 0) {
      // Lost the race — the winner is repairing (or already did) and
      // owns the inventory deduction. Never deduct twice.
      return {
        orderId: existing.id,
        orderNumber: existing.orderNumber,
        replayed: true,
        repaired: false,
      };
    }

    await this.insertExternalOrderItems(existing.id, input.items);
    await this.logEvent({
      orderId: existing.id,
      kind: "sync",
      message: `Repaired half-imported ${input.externalSource} order (${input.externalId}): ${
        input.items.length - (itemCount?.n ?? 0)
      } of ${input.items.length} item rows restored on replay`,
      actorEmail: `${input.externalSource}-sync`,
      at: this.nowIso(),
    });
    return {
      orderId: existing.id,
      orderNumber: existing.orderNumber,
      replayed: true,
      repaired: true,
    };
  }

  /**
   * Attach the provider's charge id to a pending order. Called after
   * `provider.createCharge()` returns a chargeId.
   */
  async attachProviderCharge(input: {
    orderId: string;
    providerChargeId: string;
    /** Re-stamp the order's provider along with the charge. */
    providerName?: string;
    /**
     * Method of this attempt when it is fixed up front (an in-page
     * PromptPay QR, a card-only Stripe session). NULL for a hosted page
     * where the customer picks the method there.
     */
    method?: string | null;
    /** The `attempt` token the charge was created with, if any. */
    attempt?: string | null;
  }): Promise<boolean> {
    // Only while the order is still unpaid. A /pay request that started
    // before the payment webhook landed must not overwrite the settled
    // charge id (refunds use it) or relabel the provider (refunds
    // dispatch on it) on an order that is already paid.
    //
    // 0058: the attempt is recorded in the payment ledger in the same
    // batch, guarded on this update having landed.
    const now = this.nowIso();
    let provider = input.providerName ?? null;
    if (!provider) {
      const row = await this.db
        .select({ providerName: shopOrders.providerName })
        .from(shopOrders)
        .where(eq(shopOrders.id, input.orderId))
        .limit(1)
        .get();
      provider = row?.providerName ?? "unknown";
    }
    const [res] = await this.d1.batch([
      this.d1
        .prepare(
          `UPDATE shop_orders
              SET provider_charge_id = ?1,
                  provider_name = COALESCE(?2, provider_name),
                  updated_at = ?3
            WHERE id = ?4 AND financial_status = 'pending'`,
        )
        .bind(
          input.providerChargeId,
          input.providerName ?? null,
          now,
          input.orderId,
        ),
      ...openAttemptStatements(this.d1, {
        orderId: input.orderId,
        provider,
        providerRef: input.providerChargeId,
        method: input.method ?? null,
        attempt: input.attempt ?? null,
        now,
      }),
    ]);
    return ((res?.meta as { changes?: number } | undefined)?.changes ?? 0) > 0;
  }

  /**
   * A paid order whose stock hold had lapsed, and whose units are no
   * longer on the shelf (someone else bought them meanwhile). Logged
   * loudly and written to the order timeline so the operator can refund
   * or restock — the payment itself is never undone here.
   */
  private async flagStockShortfall(
    order: Pick<ShopOrder, "id" | "orderNumber">,
    variantId: string,
  ): Promise<void> {
    console.error(
      `[shop.order] STOCK SHORTFALL on paid order ${order.orderNumber}: variant ${variantId} was paid after its hold lapsed and stock no longer covers it — refund or restock`,
    );
    await this.logEvent({
      orderId: order.id,
      kind: "note",
      message: `Stock shortfall: variant ${variantId} was paid after its stock hold lapsed and is no longer in stock. Refund or restock this order.`,
    });
  }

  /**
   * A paid order whose inventory write failed (a D1 error while claiming
   * the hold or moving the stock). The payment stands; the stock levels
   * may not reflect this sale, so the operator is told on the order
   * timeline instead of only in the worker log (#111).
   */
  private async flagInventoryCommitFailure(
    order: Pick<ShopOrder, "id" | "orderNumber">,
    variantId: string | null,
    err: unknown,
  ): Promise<void> {
    console.error(
      `[shop.order] inventory commit failed for paid order ${order.orderNumber}${variantId ? ` variant ${variantId}` : ""}:`,
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    await this.logEvent({
      orderId: order.id,
      kind: "note",
      message: `Inventory was not updated for this paid order${variantId ? ` (variant ${variantId})` : ""}: the stock write failed. Check the stock levels for this order and adjust them by hand.`,
    });
  }

  /**
   * Commit an order's linked holds at payment (see markPaid). Still
   * held → the normal commit (on_hand and reserved both drop). Lapsed →
   * on_hand only. Never throws: the customer has already paid, so
   * inventory bookkeeping failures are logged, not raised.
   */
  private async commitLinkedHolds(
    order: Pick<ShopOrder, "id" | "orderNumber">,
    holds: Array<typeof shopInventoryReservations.$inferSelect>,
  ): Promise<void> {
    const nowIso = this.nowIso();
    // A line can carry several ledger rows: the original hold that
    // lapsed plus the one /checkout/pay re-took (reacquireOrderHolds).
    // Each LINE moves stock exactly once: a live hold commits; only a
    // line with no live (or committed) hold falls back to on_hand.
    const lineHasLiveHold = new Set(
      holds
        .filter((h) => h.releasedAt === null || h.releaseReason === "committed")
        .map((h) => h.cartItemId),
    );
    const lapsedLineSeen = new Set<string>();
    for (const hold of holds) {
      if (hold.releaseReason === "committed") continue;
      if (hold.releasedAt !== null) {
        if (lineHasLiveHold.has(hold.cartItemId)) continue;
        if (lapsedLineSeen.has(hold.cartItemId)) continue;
        lapsedLineSeen.add(hold.cartItemId);
      }
      try {
        // Claim the live hold on its ledger row first (CAS): if the sweep
        // released it a moment ago, its units are already back in
        // `reserved`'s pool and this line takes the lapsed path instead.
        const stillHeld =
          hold.releasedAt === null &&
          ((
            (
              await this.d1
                .prepare(
                  `UPDATE shop_inventory_reservations
                   SET released_at = ?2, release_reason = 'committed'
                   WHERE id = ?1 AND released_at IS NULL`,
                )
                .bind(hold.id, nowIso)
                .run()
            ).meta as { changes?: number }
          )?.changes ?? 0) > 0;
        if (stillHeld) {
          await commitVariantSaleWithComponents(
            this.d1,
            hold.variantId,
            hold.quantity,
          );
        } else {
          for (const part of await expandVariantForInventory(
            this.d1,
            hold.variantId,
            hold.quantity,
          )) {
            const after = await deductVariantOnHand(
              this.d1,
              part.variantId,
              part.quantity,
            );
            // The hold lapsed and the shelf no longer covers this sale:
            // the units were sold to someone else meanwhile. The money is
            // in, so the order stays paid — but the operator must hear
            // about it (refund or restock), not find a silent clamp.
            if (after.shortBy > 0 || after.onHand < after.reserved) {
              await this.flagStockShortfall(order, part.variantId);
            }
          }
        }
      } catch (err) {
        await this.flagInventoryCommitFailure(order, hold.variantId, err);
      }
    }
  }

  /**
   * Flip a pending order to paid. Commits inventory (moves stock from
   * reserved → sold), flips cart to `ordered`, marks reservation
   * ledger rows as `committed`. Called from the webhook handler on
   * provider success.
   */
  async markPaid(input: {
    orderId: string;
    providerChargeId: string;
    /**
     * The provider that took the money, when the caller knows it (the
     * Beam / Stripe webhooks do). Used for the ledger row only; the
     * order's provider_name is re-stamped by the caller as before.
     */
    provider?: string;
    /** Payment method the gateway reported (promptpay, card, …). */
    method?: string | null;
    /** Staff "Record payment": writes a `manual` ledger row instead. */
    manual?: ManualPaymentInput | null;
  }): Promise<OrderWithItems & { justPaid: boolean }> {
    const nowIso = this.nowIso();

    // The charge ref the order pointed at before this flip — a payment
    // link's id, while the webhook reports the real charge id. Lets the
    // ledger mark the right attempt succeeded (payment-ledger.ts).
    const before = await this.db
      .select({ providerChargeId: shopOrders.providerChargeId })
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();

    // Atomic state-transition guard: only the ONE writer that flips
    // pending → paid proceeds to commit inventory. Concurrent webhook
    // retries see changes=0 and short-circuit as a no-op (idempotent).
    // Fixes double-inventory-decrement race from post-merge bug hunt.
    // #109: the CAS predicate lives on the financial axis now; the
    // legacy `status` is written as its derivation (paid+unfulfilled →
    // 'paid') in the same statement so the two can never diverge.
    //
    // 0058: the payment ledger is written in the SAME batch (one D1
    // transaction), each statement guarded on this flip having happened,
    // so the ledger and the order can never disagree and a replay
    // changes neither.
    const [flipResult] = await this.d1.batch([
      this.d1
        .prepare(
          `UPDATE shop_orders
           SET status = CASE fulfillment_status
                 WHEN 'delivered' THEN 'delivered'
                 WHEN 'fulfilled' THEN 'fulfilled'
                 ELSE 'paid' END,
               financial_status = 'paid',
               provider_charge_id = ?1,
               paid_at = ?2,
               updated_at = ?2
           WHERE id = ?3 AND financial_status = 'pending'`,
        )
        .bind(input.providerChargeId, nowIso, input.orderId),
      ...settleStatements(this.d1, {
        orderId: input.orderId,
        providerChargeId: input.providerChargeId,
        previousRef: before?.providerChargeId ?? null,
        provider: input.provider ?? null,
        method: input.method ?? null,
        now: nowIso,
        manual: input.manual ?? null,
      }),
    ]);

    const flipped = (flipResult.meta as { changes?: number })?.changes ?? 0;

    const order = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");

    if (flipped === 0) {
      // Idempotent no-op path. Already paid → return hydrated state.
      // Any other terminal status (cancelled/refunded) → log + no-op
      // rather than throw, so a late webhook doesn't blow up the
      // handler (fixes MINOR #14 from bug hunt).
      if (order.status !== "paid") {
        // eslint-disable-next-line no-console
        console.warn(
          `[shop.order] markPaid: order ${order.orderNumber} already in terminal status '${order.status}', ignoring late webhook`,
        );
      }
      // C4: `justPaid: false` tells the caller this was a retry/echo —
      // operator notifications and other winner-only side effects skip.
      return { ...(await this.hydrate(order)), justPaid: false };
    }

    // We won the transition — commit inventory + finalize side effects.
    //
    // #111: from here on every step is best-effort and isolated. The CAS
    // above makes this call the ONLY one that will ever run these steps:
    // a provider redelivery after a failure sees an already-paid order
    // (`justPaid: false`) and skips them all. So an error must never
    // escape (which also skipped every later step, and lost the receipt
    // and operator notification the caller sends on `justPaid`); it is
    // logged, and inventory failures are written to the order timeline.
    let items: Array<typeof shopOrderItems.$inferSelect> | null = null;
    try {
      items = await this.db
        .select()
        .from(shopOrderItems)
        .where(eq(shopOrderItems.orderId, order.id))
        .all();
      await this.commitInventoryForPaidOrder(order, items, nowIso);
    } catch (err) {
      await this.flagInventoryCommitFailure(order, null, err);
    }

    try {
      await this.flipCartsForPaidOrder(order, nowIso);
    } catch (err) {
      console.error(
        `[shop.order] flipping the cart for paid order ${order.orderNumber} failed:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
    }

    // 0038: finalise the discount use here, for EVERY provider — it was
    // only ever recorded on the Beam path, so card payments left
    // single-use codes reusable. Winner-only, idempotent, best-effort:
    // a bookkeeping failure must never fail a paid order.
    if (order.discountId && order.discountSatang > 0) {
      try {
        // 0072: an engine order finalises every discount it applied.
        const applied = await this.db
          .select({
            discountId: shopOrderDiscounts.discountId,
            code: shopOrderDiscounts.code,
            method: shopOrderDiscounts.method,
            amountSatang: shopOrderDiscounts.amountSatang,
          })
          .from(shopOrderDiscounts)
          .where(eq(shopOrderDiscounts.orderId, order.id))
          .all();
        const uses = applied.length
          ? applied
              .filter((d) => d.amountSatang > 0)
              .map((d) => ({
                discountId: d.discountId,
                code: d.method === "code" ? d.code : null,
                amountSatang: d.amountSatang,
              }))
          : [
              {
                discountId: order.discountId,
                // 0052: lets a re-inserted use record its redeem code.
                code: order.discountCodeSnapshot,
                amountSatang: order.discountSatang,
              },
            ];
        for (const use of uses)
          await finalizeRedemption(this.d1, {
            ...use,
            orderId: order.id,
            userId: order.userId,
            userEmail: order.email,
          });
        // §7: commit any code held centrally (Tonbab), by a retried job.
        await sweepCentralCommits(this.d1, { orderId: order.id });
      } catch (err) {
        console.error(
          `[shop.order] recording the discount use for ${order.orderNumber} failed:`,
          err instanceof Error ? dbErrorMessage(err) : err,
        );
      }
      await this.emitDiscountUses("discount.redeemed", order.id);
    }

    const paidOrder: ShopOrder = {
      ...order,
      status: "paid",
      financialStatus: "paid",
      providerChargeId: input.providerChargeId,
      paidAt: nowIso,
      updatedAt: nowIso,
    };
    // Winner-only emission — the CAS guard above means retries never
    // re-fire order.paid.
    this.emit("order.paid", this.eventPayload(paidOrder));
    await this.logEvent({
      orderId: order.id,
      kind: "paid",
      message: `Payment confirmed (${formatSatang(order.totalSatang as Satang)} via ${order.providerName ?? "provider"})`,
      at: nowIso,
    });

    let hydrated: OrderWithItems;
    try {
      hydrated = await this.hydrate(paidOrder);
    } catch (err) {
      // Still the winner: return what we have so the caller sends the
      // receipt and notification (a throw here would lose them for good).
      console.error(
        `[shop.order] reloading paid order ${order.orderNumber} failed:`,
        err instanceof Error ? dbErrorMessage(err) : err,
      );
      hydrated = { ...paidOrder, items: items ?? [], adjustments: [] };
    }
    return { ...hydrated, justPaid: true };
  }

  /**
   * markPaid step: commit the paid order's stock. Throws on a read or
   * ledger failure; markPaid catches and flags it (see there).
   */
  private async commitInventoryForPaidOrder(
    order: ShopOrder,
    items: Array<typeof shopOrderItems.$inferSelect>,
    nowIso: string,
  ): Promise<void> {
    // v4.6.0: holds linked to this order (migration 0035) say exactly
    // which units are still held. A hold that lapsed before payment (a
    // QR is payable for 30 min, a link for 60, a hold lasts 15) was
    // already given back to `reserved` — committing it again would eat
    // another shopper's hold, so its units come off `on_hand` only.
    const linked = await this.db
      .select()
      .from(shopInventoryReservations)
      .where(eq(shopInventoryReservations.orderId, order.id))
      .all();
    if (linked.length > 0) {
      await this.commitLinkedHolds(order, linked);
    } else {
      // Orders from before 0035: no link, so the original heuristic.
      for (const item of items) {
        try {
          await commitVariantSaleWithComponents(
            this.d1,
            item.variantId,
            item.quantity,
          );
        } catch (err) {
          // Customer already charged — never fail a paid order over
          // inventory bookkeeping. Log, tell the operator, continue.
          await this.flagInventoryCommitFailure(order, item.variantId, err);
        }
      }

      // Mark reservation ledger rows for THIS order's cart as committed.
      // Fixes email-scope bug — was previously matching every cart with
      // the same email (historical purchases got their ledger rewritten).
      // Uses variantId + qty to identify likely reservations; the sweep
      // cron already handles rows that don't match.
      const variantQtyPairs = items.map((i) => ({
        variantId: i.variantId,
        quantity: i.quantity,
      }));
      if (variantQtyPairs.length > 0) {
        const activeReservationIds = await this.db
          .select()
          .from(shopInventoryReservations)
          .where(
            and(
              inArray(
                shopInventoryReservations.variantId,
                variantQtyPairs.map((p) => p.variantId),
              ),
              isNull(shopInventoryReservations.releasedAt),
            ),
          )
          .all();
        const idsToRelease: string[] = [];
        const needByVariant = new Map<string, number>();
        for (const p of variantQtyPairs) {
          needByVariant.set(
            p.variantId,
            (needByVariant.get(p.variantId) ?? 0) + p.quantity,
          );
        }
        for (const r of activeReservationIds) {
          if (r.releasedAt) continue;
          const need = needByVariant.get(r.variantId) ?? 0;
          if (need <= 0) continue;
          idsToRelease.push(r.id);
          needByVariant.set(r.variantId, need - r.quantity);
        }
        if (idsToRelease.length > 0) {
          await this.db
            .update(shopInventoryReservations)
            .set({ releasedAt: nowIso, releaseReason: "committed" })
            .where(inArray(shopInventoryReservations.id, idsToRelease));
        }
      }
    }
  }

  /**
   * markPaid step: move the order's cart to `ordered`. Throws on
   * failure; markPaid catches and logs it.
   */
  private async flipCartsForPaidOrder(
    order: ShopOrder,
    nowIso: string,
  ): Promise<void> {
    // Flip cart(s) matching this order's email + checkout_started
    // status. Multiple carts with same email is rare; scoping tightly
    // to checkout_started avoids touching already-ordered carts.
    //
    // Per-cart, with the same supersede-by-rename treatment as
    // startCheckout and the sweep (#154): `shop_carts` is UNIQUE on
    // (session_id, status), so a returning customer whose session
    // already owns an `ordered` cart from a previous purchase would
    // make a bulk flip violate the index — INSIDE the payment webhook,
    // after inventory has committed. The order would be paid in the DB
    // while the webhook 500s and Beam retries against the idempotent
    // flip guard. Tombstoning the OLD ordered cart first (it is
    // history; the fresh purchase should own the live `ordered` slot)
    // keeps this flip collision-free.
    //
    // 0038: only THIS order's cart. Matching by email flipped other
    // pending orders' carts too — and anyone's, given their address.
    // Pre-0038 orders carry no cart link and keep the email match.
    const cartsToFlip = await this.db
      .select({
        id: shopCarts.id,
        sessionId: shopCarts.sessionId,
      })
      .from(shopCarts)
      .where(
        order.cartId
          ? and(
              eq(shopCarts.id, order.cartId),
              eq(shopCarts.status, "checkout_started"),
            )
          : and(
              eq(shopCarts.email, order.email),
              eq(shopCarts.status, "checkout_started"),
            ),
      );
    for (const cart of cartsToFlip) {
      const priorOrdered = await this.db
        .select({
          id: shopCarts.id,
          previousSessionId: shopCarts.previousSessionId,
          sessionId: shopCarts.sessionId,
        })
        .from(shopCarts)
        .where(
          and(
            eq(shopCarts.sessionId, cart.sessionId),
            eq(shopCarts.status, "ordered"),
          ),
        )
        .limit(1)
        .get();
      if (priorOrdered) {
        await this.db
          .update(shopCarts)
          .set({
            sessionId: `superseded:${priorOrdered.id}`,
            previousSessionId:
              priorOrdered.previousSessionId ?? priorOrdered.sessionId,
            updatedAt: nowIso,
          })
          .where(eq(shopCarts.id, priorOrdered.id));
      }
      await this.db
        .update(shopCarts)
        .set({ status: "ordered", updatedAt: nowIso })
        .where(eq(shopCarts.id, cart.id));
    }
  }

  /**
   * Payment failed / cancelled — release reservations, mark order
   * cancelled. Idempotent.
   */
  async markCancelled(input: {
    orderId: string;
    /** Timeline wording; defaults to the payment-failed/abandoned text. */
    reason?: string;
    /** 0071: why a reserved discount use is released (event `reason`). */
    cause?: "cancelled" | "expired";
  }): Promise<boolean> {
    const order = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();
    if (!order) return false;
    // #109: guard on the financial axis (mirrors the old legacy-status
    // guard — cancelled/refunded orders are terminal for this path).
    if (
      order.financialStatus === "cancelled" ||
      order.financialStatus === "refunded"
    ) {
      return false;
    }

    // Claim the transition first (CAS on the financial axis) so two
    // cancellers — the expiry sweep and an operator, say — can never
    // both release the same stock.
    const nowIso = this.nowIso();
    const claim = await this.d1
      .prepare(
        `UPDATE shop_orders
         SET financial_status = 'cancelled', status = 'cancelled',
             cancelled_at = ?2, updated_at = ?2
         WHERE id = ?1 AND financial_status = ?3`,
      )
      .bind(order.id, nowIso, order.financialStatus)
      .run();
    if (((claim.meta as { changes?: number })?.changes ?? 0) === 0) {
      return false;
    }

    const items = await this.db
      .select()
      .from(shopOrderItems)
      .where(eq(shopOrderItems.orderId, order.id))
      .all();

    // 0035 holds linked to this order say exactly which units are still
    // held. A hold that already lapsed was given back by the sweep —
    // releasing it again here would eat another shopper's hold. Only an
    // unpaid order still owns holds; a paid one committed them.
    const linkedHolds =
      order.financialStatus === "pending"
        ? await this.db
            .select()
            .from(shopInventoryReservations)
            .where(eq(shopInventoryReservations.orderId, order.id))
            .all()
        : [];

    // Inventory unwind depends on how the stock was taken (#160 Phase
    // E). Keyed on the ORDER here — not the calling path — so an
    // admin-UI cancel of a POS order behaves exactly like a sync-path
    // cancel.
    //
    //  - Native (web) orders reserved stock at checkout-start:
    //    releaseVariant() gives the reservation back.
    //  - External (POS) orders NEVER reserved: releaseVariant() would
    //    decrement `reserved` that belongs to live web customers'
    //    carts — silently stealing their holds. Instead, if the import
    //    deducted on-hand (order arrived paid), put those units back.
    //    An unpaid external order deducted nothing → nothing to unwind.
    const isExternal =
      Boolean(order.externalSource) || order.channel === "tonbab_pos";
    if (!isExternal && linkedHolds.length > 0) {
      for (const hold of linkedHolds) {
        if (hold.releasedAt !== null) continue;
        // CAS on the ledger row: whoever marks it released gives the
        // units back — never the sweep AND this path.
        const res = await this.d1
          .prepare(
            `UPDATE shop_inventory_reservations
             SET released_at = ?2, release_reason = 'released'
             WHERE id = ?1 AND released_at IS NULL`,
          )
          .bind(hold.id, nowIso)
          .run();
        if (((res.meta as { changes?: number })?.changes ?? 0) === 0) continue;
        try {
          await releaseVariantWithComponents(
            this.d1,
            hold.variantId,
            hold.quantity,
          );
        } catch {
          /* variant may be gone */
        }
      }
    }
    for (const item of isExternal || linkedHolds.length === 0 ? items : []) {
      try {
        if (isExternal) {
          if (
            order.financialStatus === "paid" ||
            order.financialStatus === "partially_refunded"
          ) {
            await restoreVariantOnHand(this.d1, item.variantId, item.quantity);
          }
        } else {
          await releaseVariantWithComponents(
            this.d1,
            item.variantId,
            item.quantity,
          );
        }
      } catch {
        /* variant may be gone */
      }
    }

    // A reserved discount use goes back to the code (0038).
    const cause = input.cause ?? "cancelled";
    try {
      const released = await releaseRedemption(this.d1, order.id, cause);
      if (released.length > 0) {
        await this.emitDiscountUses(
          "discount.released",
          order.id,
          released,
          cause,
        );
      }
    } catch {
      /* best-effort: an orphan reservation only over-counts one use */
    }

    this.emit(
      "order.cancelled",
      this.eventPayload({
        ...order,
        status: "cancelled",
        financialStatus: "cancelled",
        cancelledAt: nowIso,
        updatedAt: nowIso,
      }),
    );
    await this.logEvent({
      orderId: order.id,
      kind: "cancelled",
      message: input.reason ?? "Order cancelled (payment failed or abandoned)",
      at: nowIso,
    });
    return true;
  }

  /**
   * Cancel UNPAID orders nobody can still be paying for (#F03/#F11):
   * pending, created by this checkout (not an external sync), and with
   * no activity — order creation or the last charge minted by
   * /checkout/pay — for longer than `windowMs`. Cancelling releases any
   * hold still live and gives a reserved discount use back.
   *
   * The window must outlive every charge the store hands out: Beam QRs
   * live 30 minutes and payment links 60, but a Stripe Checkout Session
   * stays payable for 24 hours, so the default is 48 hours from the last
   * charge. Money that still lands on a cancelled order is not lost — the
   * settle paths log it loudly for a manual refund or reinstatement.
   *
   * Bounded per run (`limit`) so a backlog cannot stall the sweep.
   */
  async expireStalePendingOrders(
    now: Date = new Date(),
    opts: { windowMs?: number; limit?: number } = {},
  ): Promise<number> {
    const windowMs = opts.windowMs ?? PENDING_ORDER_EXPIRY_MS;
    if (!(windowMs > 0)) return 0;
    const cutoff = new Date(now.getTime() - windowMs).toISOString();
    const stale = await this.db
      .select({ id: shopOrders.id })
      .from(shopOrders)
      .where(
        and(
          eq(shopOrders.financialStatus, "pending"),
          isNull(shopOrders.externalSource),
          sql`${shopOrders.updatedAt} < ${cutoff}`,
          // 0060: a transfer slip waiting for staff means the buyer says
          // they paid. Never cancel under them; staff decide first.
          sql`NOT EXISTS (SELECT 1 FROM shop_slip_checks sc
                WHERE sc.order_id = ${shopOrders.id}
                  AND sc.status IN ('needs_review','mismatch'))`,
          // PR 7: a cash-on-delivery order is unpaid until the courier
          // brings the cash back, often after it shipped. Staff cancel a
          // refused parcel by hand; the sweep never does.
          sql`COALESCE(${shopOrders.providerName}, '') <> 'cod'`,
        ),
      )
      .limit(opts.limit ?? 50)
      .all();
    let cancelled = 0;
    for (const row of stale) {
      if (
        await this.markCancelled({
          orderId: row.id,
          reason: "Order expired unpaid",
          cause: "expired",
        })
      ) {
        cancelled++;
      }
    }
    return cancelled;
  }

  /**
   * Sum of prior refunds for an order, in POSITIVE satang, derived by
   * summing the adjustments ledger (#110) — the ledger is the source
   * of truth; nothing ever mutates a refunded counter.
   */
  async refundedTotalSatang(orderId: string): Promise<number> {
    const rows = await this.db
      .select({
        total: sql<
          number | null
        >`SUM(ABS(${shopOrderAdjustments.amountSatang}))`,
      })
      .from(shopOrderAdjustments)
      .where(
        and(
          eq(shopOrderAdjustments.orderId, orderId),
          inArray(shopOrderAdjustments.kind, ["refund_full", "refund_partial"]),
        ),
      )
      .all();
    return rows[0]?.total ?? 0;
  }

  /** Net amount the customer has paid = order total − ledger refunds. */
  async paidTotalSatang(orderId: string): Promise<number> {
    const order = await this.db
      .select({ totalSatang: shopOrders.totalSatang })
      .from(shopOrders)
      .where(eq(shopOrders.id, orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");
    return order.totalSatang - (await this.refundedTotalSatang(orderId));
  }

  /**
   * Remaining refundable balance (#110) — the guard the admin route
   * used to compute inline now lives in the domain, so every caller
   * (admin action, webhook echo, future API) inherits it.
   */
  async refundableSatang(orderId: string): Promise<number> {
    return this.paidTotalSatang(orderId);
  }

  /**
   * Has a refund with this idempotency key already been recorded?
   * Lets a sync caller distinguish "replay of a refund we already
   * booked" from "a new refund against an exhausted balance" BEFORE
   * consulting the balance — without that, a replay of a full refund
   * reads as `skipped` and a genuinely new over-balance refund reads
   * as success (audit MAJOR 7b).
   */
  async findRefundByIdempotencyKey(
    idempotencyKey: string,
  ): Promise<{ adjustmentId: string; amountSatang: number } | null> {
    const row = await this.db
      .select({
        id: shopOrderAdjustments.id,
        amountSatang: shopOrderAdjustments.amountSatang,
      })
      .from(shopOrderAdjustments)
      .where(eq(shopOrderAdjustments.idempotencyKey, idempotencyKey))
      .limit(1)
      .get();
    return row
      ? { adjustmentId: row.id, amountSatang: Math.abs(row.amountSatang) }
      : null;
  }

  /**
   * Record a refund (partial or full) — appends an order_adjustments
   * ledger row, then derives the financial axis from the LEDGER SUM
   * vs the order total (partially_refunded below, refunded at/above).
   * Does NOT call the provider — the caller does that (so refund
   * attempts can fail cleanly without a stale DB row).
   *
   * Idempotency (#110): when `idempotencyKey` is supplied (admin UI
   * nonce, webhook-derived key) a replay with the SAME key and SAME
   * orderId+amount is a no-op returning the original row. The same
   * key with a DIFFERENT amount/order errors — a reused key must
   * never confirm a different refund. Enforced both by pre-check and
   * by the UNIQUE partial index (concurrent duplicate resolves via
   * re-read after the constraint fires).
   */
  async recordRefund(input: {
    orderId: string;
    amountSatang: number;
    reason?: string;
    createdBy?: string;
    /** Acting admin's email for the timeline (C2); null = system. */
    actorEmail?: string;
    kind: "refund_full" | "refund_partial";
    idempotencyKey?: string;
    providerRefundId?: string;
  }): Promise<{
    adjustmentId: string;
    replayed: boolean;
    refundedTotalSatang: number;
    financialStatus: OrderFinancialStatus;
  }> {
    const amount = Math.abs(input.amountSatang);
    if (!Number.isInteger(amount) || amount <= 0) {
      throw new ShopValidationError(
        "Refund amount must be a positive integer satang value",
        "amountSatang",
      );
    }

    const order = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");
    if (!orderHasBeenPaid(order)) {
      throw new ShopValidationError(
        `Order ${order.orderNumber} has not been paid — there is nothing to refund`,
        "orderId",
      );
    }

    const findByKey = async () =>
      input.idempotencyKey
        ? await this.db
            .select()
            .from(shopOrderAdjustments)
            .where(
              eq(shopOrderAdjustments.idempotencyKey, input.idempotencyKey),
            )
            .limit(1)
            .get()
        : undefined;

    const asReplay = async (existing: {
      id: string;
      orderId: string;
      amountSatang: number;
    }) => {
      // Body-fingerprint check: same key, different request → error,
      // never a silent confirmation of the wrong refund.
      if (
        existing.orderId !== input.orderId ||
        Math.abs(existing.amountSatang) !== amount
      ) {
        throw new ShopValidationError(
          `Idempotency key '${input.idempotencyKey}' was already used for a different refund`,
          "idempotencyKey",
        );
      }
      const refundedTotal = await this.refundedTotalSatang(input.orderId);
      const fresh = await this.db
        .select({ financialStatus: shopOrders.financialStatus })
        .from(shopOrders)
        .where(eq(shopOrders.id, input.orderId))
        .limit(1)
        .get();
      return {
        adjustmentId: existing.id,
        replayed: true,
        refundedTotalSatang: refundedTotal,
        financialStatus: (fresh?.financialStatus ??
          order.financialStatus) as OrderFinancialStatus,
      };
    };

    const priorRow = await findByKey();
    if (priorRow) return asReplay(priorRow);

    // The same PROVIDER refund recorded under a different key: the
    // admin action and the provider's refund webhook both book the
    // refund they see, keyed differently (form nonce vs
    // `<provider>:refund:<id>`). Whichever lands second is a replay.
    const findByProviderRefundId = async () =>
      input.providerRefundId
        ? await this.db
            .select()
            .from(shopOrderAdjustments)
            .where(
              and(
                eq(shopOrderAdjustments.orderId, input.orderId),
                eq(
                  shopOrderAdjustments.providerRefundId,
                  input.providerRefundId,
                ),
              ),
            )
            .limit(1)
            .get()
        : undefined;
    const priorProviderRow = await findByProviderRefundId();
    if (priorProviderRow) return asReplay(priorProviderRow);

    const nowIso = this.nowIso();
    const adjustmentId = nanoid();
    // ONE statement, so the balance check and the insert are atomic:
    // a read-then-insert lets two concurrent refunds both see the same
    // remaining balance and together book more than the order total,
    // or lets the admin action and the provider's webhook both book
    // the same provider refund. The row is inserted only if it still
    // fits the remaining balance and its provider refund id is not
    // already in the ledger.
    let inserted: number;
    try {
      const res = await this.d1
        .prepare(
          `INSERT INTO shop_order_adjustments
             (id, order_id, kind, amount_satang, reason, created_by,
              created_at, provider_refund_id, idempotency_key)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9
           WHERE (SELECT total_satang FROM shop_orders WHERE id = ?2)
                 - COALESCE((SELECT SUM(ABS(amount_satang))
                               FROM shop_order_adjustments
                              WHERE order_id = ?2
                                AND kind IN ('refund_full', 'refund_partial')), 0)
                 >= ?10
             AND (?8 IS NULL OR NOT EXISTS (
                   SELECT 1 FROM shop_order_adjustments
                    WHERE order_id = ?2 AND provider_refund_id = ?8))`,
        )
        .bind(
          adjustmentId,
          input.orderId,
          input.kind,
          -amount, // refunds are negative in the ledger
          input.reason ?? null,
          input.createdBy ?? null,
          nowIso,
          input.providerRefundId ?? null,
          input.idempotencyKey ?? null,
          amount,
        )
        .run();
      inserted = (res.meta as { changes?: number })?.changes ?? 0;
    } catch (err) {
      const msg = dbErrorMessage(err);
      if (msg.includes("UNIQUE") && msg.includes("idempotency_key")) {
        const winner = await findByKey();
        if (winner) return asReplay(winner);
      }
      throw err;
    }

    if (inserted === 0) {
      // Lost a race: either the provider refund was booked meanwhile
      // (a replay) or the balance no longer covers this amount.
      const providerWinner = await findByProviderRefundId();
      if (providerWinner) return asReplay(providerWinner);
      const priorRefunded = await this.refundedTotalSatang(input.orderId);
      const refundable = order.totalSatang - priorRefunded;
      throw new ShopValidationError(
        `Refund of ${amount} satang exceeds remaining refundable balance (${refundable} of ${order.totalSatang} total; ${priorRefunded} already refunded)`,
        "amountSatang",
      );
    }

    const refundedTotal = await this.refundedTotalSatang(input.orderId);
    const financialStatus: OrderFinancialStatus =
      refundedTotal >= order.totalSatang ? "refunded" : "partially_refunded";
    await this.db
      .update(shopOrders)
      .set({
        financialStatus,
        status: deriveLegacyStatus(financialStatus, order.fulfillmentStatus),
        refundedAt: financialStatus === "refunded" ? nowIso : order.refundedAt,
        updatedAt: nowIso,
      })
      .where(eq(shopOrders.id, input.orderId));

    this.emit("order.refunded", {
      ...this.eventPayload({
        ...order,
        financialStatus,
        status: deriveLegacyStatus(financialStatus, order.fulfillmentStatus),
      }),
      refundAmountSatang: amount,
      refundedTotalSatang: refundedTotal,
      refundKind: input.kind,
      providerRefundId: input.providerRefundId ?? null,
    });

    // C2: the write-only refund `reason` (B6) finally becomes readable —
    // amount + reason land on the timeline. Winner-only: idempotent
    // replays return above and never duplicate the event.
    await this.logEvent({
      orderId: input.orderId,
      kind: "refund",
      message: `Refunded ${formatSatang(amount as Satang)}${
        input.kind === "refund_full" ? " (full)" : ""
      }${input.reason ? ` — ${input.reason}` : ""}`,
      actorEmail: input.actorEmail ?? null,
      at: nowIso,
    });

    return {
      adjustmentId,
      replayed: false,
      refundedTotalSatang: refundedTotal,
      financialStatus,
    };
  }

  /**
   * Flip a paid order to fulfilled. Called from the admin dashboard.
   * #109: CAS on the fulfillment axis; a partially refunded order can
   * still ship its remaining items.
   *
   * C1: the winner also records a shop_fulfillments row (carrier +
   * tracking number), appends the timeline event, and carries the
   * tracking data in the order.fulfilled payload so webhook consumers
   * (LINE bots, Shippop bridges) see it without a second query.
   * Returns the fulfillment row when the transition happened, null on
   * the idempotent no-op path (already fulfilled / not payable).
   */
  async markFulfilled(
    orderId: string,
    opts: {
      carrier?: string | null;
      trackingNumber?: string | null;
      actorEmail?: string | null;
    } = {},
  ): Promise<ShopFulfillment | null> {
    const nowIso = this.nowIso();
    const result = await this.d1
      .prepare(
        `UPDATE shop_orders
         SET fulfillment_status = 'fulfilled',
             status = CASE financial_status
               WHEN 'paid' THEN 'fulfilled'
               WHEN 'partially_refunded' THEN 'fulfilled'
               ELSE status END,
             fulfilled_at = ?1,
             updated_at = ?1
         WHERE id = ?2
           AND fulfillment_status = 'unfulfilled'
           AND (financial_status IN ('paid', 'partially_refunded')
                -- PR 7: cash on delivery ships before it is paid
                -- (cod.ts canFulfilUnpaid). Every other unpaid order
                -- is still refused.
                OR (financial_status = 'pending' AND provider_name = 'cod'))`,
      )
      .bind(nowIso, orderId)
      .run();
    const changed = (result.meta as { changes?: number })?.changes ?? 0;
    if (changed === 0) return null;

    const fulfillment: ShopFulfillment = {
      id: nanoid(),
      orderId,
      carrier: opts.carrier ?? null,
      trackingNumber: opts.trackingNumber ?? null,
      fulfilledAt: nowIso,
      notifiedAt: null,
    };
    await this.db.insert(shopFulfillments).values(fulfillment);

    const trackingBits = [
      opts.carrier ? carrierLabel(opts.carrier) : null,
      opts.trackingNumber ?? null,
    ].filter(Boolean);
    await this.logEvent({
      orderId,
      kind: "fulfilled",
      message:
        trackingBits.length > 0
          ? `Shipped via ${trackingBits.join(" — ")}`
          : "Marked fulfilled",
      actorEmail: opts.actorEmail ?? null,
      at: nowIso,
    });

    // Existing order.fulfilled event, now with tracking in the payload.
    if (this.emitEvent) {
      const row = await this.db
        .select()
        .from(shopOrders)
        .where(eq(shopOrders.id, orderId))
        .limit(1)
        .get();
      if (row) {
        this.emit("order.fulfilled", {
          ...this.eventPayload(row),
          carrier: fulfillment.carrier,
          trackingNumber: fulfillment.trackingNumber,
        });
      }
    }
    return fulfillment;
  }

  /**
   * Latest fulfillment row for an order (C1). Order-level today; the
   * newest row is the one shown to customers and emailed.
   */
  async latestFulfillment(orderId: string): Promise<ShopFulfillment | null> {
    const row = await this.db
      .select()
      .from(shopFulfillments)
      .where(eq(shopFulfillments.orderId, orderId))
      .orderBy(sql`${shopFulfillments.fulfilledAt} DESC`)
      .limit(1)
      .get();
    return row ?? null;
  }

  /** Stamp the shipped-email send time on a fulfillment (C1). */
  async markFulfillmentNotified(fulfillmentId: string): Promise<void> {
    await this.db
      .update(shopFulfillments)
      .set({ notifiedAt: this.nowIso() })
      .where(eq(shopFulfillments.id, fulfillmentId));
  }

  async markDelivered(
    orderId: string,
    opts: { actorEmail?: string | null } = {},
  ): Promise<void> {
    const nowIso = this.nowIso();
    const result = await this.d1
      .prepare(
        `UPDATE shop_orders
         SET fulfillment_status = 'delivered',
             status = CASE financial_status
               WHEN 'paid' THEN 'delivered'
               WHEN 'partially_refunded' THEN 'delivered'
               ELSE status END,
             delivered_at = ?1,
             updated_at = ?1
         WHERE id = ?2
           AND fulfillment_status = 'fulfilled'
           AND (financial_status IN ('paid', 'partially_refunded')
                OR (financial_status = 'pending' AND provider_name = 'cod'))`,
      )
      .bind(nowIso, orderId)
      .run();
    const changed = (result.meta as { changes?: number })?.changes ?? 0;
    if (changed > 0) {
      await this.emitForOrder("order.delivered", orderId);
      await this.logEvent({
        orderId,
        kind: "delivered",
        message: "Marked delivered",
        actorEmail: opts.actorEmail ?? null,
        at: nowIso,
      });
    }
  }

  /** Re-read an order and emit an event with its current state. */
  private async emitForOrder(event: string, orderId: string): Promise<void> {
    if (!this.emitEvent) return;
    const row = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, orderId))
      .limit(1)
      .get();
    if (row) this.emit(event, this.eventPayload(row));
  }

  // ── Timeline + notes (C2) ───────────────────────────────

  /**
   * Admin free-text note on the order timeline. Unlike transition
   * events this is NOT best-effort — the note is the whole write, so
   * a failure must surface to the form.
   */
  async addOrderNote(input: {
    orderId: string;
    message: string;
    actorEmail?: string | null;
  }): Promise<ShopOrderEvent> {
    const message = input.message.trim();
    if (!message) {
      throw new ShopValidationError("Note cannot be empty", "message");
    }
    const order = await this.db
      .select({ id: shopOrders.id })
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");
    const row: ShopOrderEvent = {
      id: nanoid(),
      orderId: input.orderId,
      kind: "note",
      message,
      actorEmail: input.actorEmail ?? null,
      createdAt: this.nowIso(),
    };
    await this.db.insert(shopOrderEvents).values(row);
    return row;
  }

  /** Timeline for an order, newest first (C2). */
  async listOrderEvents(orderId: string): Promise<ShopOrderEvent[]> {
    return this.db
      .select()
      .from(shopOrderEvents)
      .where(eq(shopOrderEvents.orderId, orderId))
      .orderBy(
        sql`${shopOrderEvents.createdAt} DESC, ${shopOrderEvents.id} DESC`,
      )
      .all();
  }

  // ── Returns v1 (C10) ────────────────────────────────────

  /**
   * Which return-machine states an order's `return_status` axis shows.
   * requested/approved/received map 1:1; both terminals collapse to
   * 'resolved' (#109's enum has one terminal on purpose — "was it
   * refunded or rejected" is the RETURN row's business, the axis only
   * says "no return in flight").
   */
  private static RETURN_AXIS: Record<ReturnState, OrderReturnStatus> = {
    requested: "requested",
    approved: "approved",
    received: "received",
    refunded: "resolved",
    rejected: "resolved",
  };

  /** Legal transitions of the returns state machine (C10). */
  private static RETURN_TRANSITIONS: Record<ReturnState, ReturnState[]> = {
    requested: ["approved", "rejected"],
    approved: ["received", "rejected"],
    received: ["refunded"],
    refunded: [],
    rejected: [],
  };

  /**
   * Customer-initiated return request. Guards:
   *   - financial axis must be paid | partially_refunded (nothing to
   *     return before payment; fully refunded orders are done),
   *   - fulfillment axis must be fulfilled | delivered (you cannot
   *     return what never shipped),
   *   - no other return may be in flight (requested/approved/received).
   * Auth (possession of order-number + email) is the ROUTE's job —
   * same model as /lookup.
   */
  async requestReturn(input: {
    orderId: string;
    reasonText?: string | null;
    items?: Array<{ orderItemId: string; quantity: number }> | null;
  }): Promise<ShopReturn> {
    const order = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, input.orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");
    if (
      order.financialStatus !== "paid" &&
      order.financialStatus !== "partially_refunded"
    ) {
      throw new ShopValidationError(
        `Order is not returnable (financial status: ${order.financialStatus})`,
        "financialStatus",
      );
    }
    if (
      order.fulfillmentStatus !== "fulfilled" &&
      order.fulfillmentStatus !== "delivered"
    ) {
      throw new ShopValidationError(
        `Order has not shipped yet (fulfillment status: ${order.fulfillmentStatus})`,
        "fulfillmentStatus",
      );
    }
    const open = (await this.listReturns(input.orderId)).find(
      (r) =>
        r.state === "requested" ||
        r.state === "approved" ||
        r.state === "received",
    );
    if (open) {
      throw new ShopValidationError(
        `A return is already in progress (${open.state})`,
        "returnStatus",
      );
    }

    const nowIso = this.nowIso();
    const row: ShopReturn = {
      id: nanoid(),
      orderId: input.orderId,
      state: "requested",
      reasonText: input.reasonText?.trim() || null,
      itemsJson:
        input.items && input.items.length > 0
          ? JSON.stringify(input.items)
          : null,
      createdAt: nowIso,
      resolvedAt: null,
    };
    await this.db.insert(shopReturns).values(row);
    await this.syncReturnAxis(order, "requested", nowIso);
    await this.logEvent({
      orderId: input.orderId,
      kind: "return_requested",
      message: `Customer requested a return${row.reasonText ? ` — ${row.reasonText}` : ""}`,
      at: nowIso,
    });
    return row;
  }

  /**
   * Admin-side return transition (C10). Validates against
   * RETURN_TRANSITIONS; the refund MONEY for received → refunded goes
   * through the existing recordRefund() ledger path first (the admin
   * route wires the two together) — this method only moves state.
   */
  async transitionReturn(input: {
    returnId: string;
    to: ReturnState;
    actorEmail?: string | null;
  }): Promise<ShopReturn> {
    const ret = await this.db
      .select()
      .from(shopReturns)
      .where(eq(shopReturns.id, input.returnId))
      .limit(1)
      .get();
    if (!ret) throw new ShopValidationError("Return not found", "returnId");
    const legal = OrderService.RETURN_TRANSITIONS[ret.state as ReturnState];
    if (!legal?.includes(input.to)) {
      throw new ShopValidationError(
        `Illegal return transition ${ret.state} → ${input.to}`,
        "state",
      );
    }
    const order = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, ret.orderId))
      .limit(1)
      .get();
    if (!order) throw new ShopValidationError("Order not found", "orderId");

    const nowIso = this.nowIso();
    const terminal = input.to === "refunded" || input.to === "rejected";
    await this.db
      .update(shopReturns)
      .set({
        state: input.to,
        resolvedAt: terminal ? nowIso : null,
      })
      .where(eq(shopReturns.id, ret.id));
    await this.syncReturnAxis(order, input.to, nowIso);

    const eventKind: OrderEventKind = (
      {
        approved: "return_approved",
        received: "return_received",
        refunded: "return_refunded",
        rejected: "return_rejected",
      } as Record<string, OrderEventKind>
    )[input.to];
    const messages: Record<string, string> = {
      approved: "Return approved",
      received: "Return received",
      refunded: "Return refunded",
      rejected: "Return rejected",
    };
    await this.logEvent({
      orderId: ret.orderId,
      kind: eventKind,
      message: messages[input.to],
      actorEmail: input.actorEmail ?? null,
      at: nowIso,
    });
    return { ...ret, state: input.to, resolvedAt: terminal ? nowIso : null };
  }

  /** Returns for an order, newest first (C10). */
  async listReturns(orderId: string): Promise<ShopReturn[]> {
    return this.db
      .select()
      .from(shopReturns)
      .where(eq(shopReturns.orderId, orderId))
      .orderBy(sql`${shopReturns.createdAt} DESC, ${shopReturns.id} DESC`)
      .all();
  }

  /** Project a return state onto the order's return_status axis (#109). */
  private async syncReturnAxis(
    order: ShopOrder,
    state: ReturnState,
    nowIso: string,
  ): Promise<void> {
    await this.db
      .update(shopOrders)
      .set({
        returnStatus: OrderService.RETURN_AXIS[state],
        updatedAt: nowIso,
      })
      .where(eq(shopOrders.id, order.id));
  }

  // ── Queries ─────────────────────────────────────────────

  async getOrder(orderId: string): Promise<OrderWithItems | null> {
    const row = await this.db
      .select()
      .from(shopOrders)
      .where(eq(shopOrders.id, orderId))
      .limit(1)
      .get();
    return row ? this.hydrate(row) : null;
  }

  async getOrderByNumber(
    orderNumber: string,
    email?: string,
  ): Promise<OrderWithItems | null> {
    // Email comparison is case-insensitive, like every other access
    // path (order-access.ts normalises both sides): addresses were
    // stored as typed before checkout started lowercasing them.
    const conditions = email
      ? and(
          eq(shopOrders.orderNumber, orderNumber),
          sql`lower(${shopOrders.email}) = ${email.trim().toLowerCase()}`,
        )
      : eq(shopOrders.orderNumber, orderNumber);
    const row = await this.db
      .select()
      .from(shopOrders)
      .where(conditions)
      .limit(1)
      .get();
    return row ? this.hydrate(row) : null;
  }

  async listOrders(
    opts: {
      status?: ShopOrder["status"];
      limit?: number;
      offset?: number;
    } = {},
  ): Promise<ShopOrder[]> {
    const limit = Math.min(opts.limit ?? 50, 200);
    const offset = opts.offset ?? 0;
    return opts.status
      ? this.db
          .select()
          .from(shopOrders)
          .where(eq(shopOrders.status, opts.status))
          .orderBy(sql`${shopOrders.createdAt} DESC`)
          .limit(limit)
          .offset(offset)
          .all()
      : this.db
          .select()
          .from(shopOrders)
          .orderBy(sql`${shopOrders.createdAt} DESC`)
          .limit(limit)
          .offset(offset)
          .all();
  }

  private async hydrate(order: ShopOrder): Promise<OrderWithItems> {
    const [items, adjustments] = await Promise.all([
      this.db
        .select()
        .from(shopOrderItems)
        .where(eq(shopOrderItems.orderId, order.id))
        .all(),
      this.db
        .select()
        .from(shopOrderAdjustments)
        .where(eq(shopOrderAdjustments.orderId, order.id))
        .all(),
    ]);
    return {
      ...order,
      items,
      adjustments: adjustments.map((a) => ({
        id: a.id,
        kind: a.kind,
        amountSatang: a.amountSatang,
        reason: a.reason,
        createdAt: a.createdAt,
      })),
    };
  }
}

/**
 * Freeze a cart's attribution onto an order, adding the discount code
 * used at checkout. NULL stays NULL: no consent means no attribution,
 * even when a code was used (the order's own discount columns carry
 * that).
 */
export function snapshotAttribution(
  cartAttributionJson: string | null | undefined,
  discountCode: string | null,
): string | null {
  const parsed = parseOrderAttribution(cartAttributionJson);
  if (!parsed || !parsed.first_touch) return null;
  return JSON.stringify({ ...parsed, discount_code: discountCode });
}
