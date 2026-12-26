import { dbErrorMessage } from "$lib/db-error";
/**
 * Cart service — session-cookie-scoped, wired to inventory reservation
 * primitives. Called by:
 *   - POST /api/shop/cart/items — add/update/remove line items
 *   - POST /api/shop/cart/checkout/start — flip cart to
 *     checkout_started + reserve inventory for 15 minutes
 *   - Scheduled Worker cron — sweep expired reservations
 *
 * Design decisions:
 *
 * 1. **One "open" cart per session at a time** (enforced by the
 *    UNIQUE index on (session_id, status)). If a customer signs in
 *    mid-cart, the sessionId rotates; the cart_carts.previousSessionId
 *    column is set so a second browser tab of the same guest doesn't
 *    lose items on refresh.
 *
 * 2. **Price snapshot on cart_items** — a variant price change while
 *    the customer is shopping shows the new price at checkout as a
 *    delta line, not silently rewrites the cart.
 *
 * 3. **Reservation happens at checkout-start, not add-to-cart** —
 *    reserving on add would let stalled carts starve honest buyers.
 *    Add-to-cart is O(1) and doesn't touch inventory. Reserve happens
 *    when the customer commits to a payment intent.
 *
 * 4. **Reject-not-retry on race**. If two carts start checkout for the
 *    same last unit, exactly one succeeds; the other gets a clean
 *    OUT_OF_STOCK line-level error. Never sleep-and-retry.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, inArray, isNull, lt, ne, sql } from "drizzle-orm";
import { nanoid } from "nanoid";
import {
  shopBundleComponents,
  shopProducts,
  shopProductLocalizations,
  shopProductVariants,
  shopInventoryItems,
  shopInventoryLevels,
} from "./schema";
import {
  shopCarts,
  shopCartItems,
  shopInventoryReservations,
  type ShopCart,
  type ShopCartItem,
  type ShopCartItemWithContext,
} from "./schema-cart";
// Bundle-aware wrappers (#165): identity for an ordinary variant, and
// an all-or-nothing fan-out across component variants for a bundle.
// The underlying oversell CAS is unchanged — see bundles.ts.
import {
  chunk,
  releaseVariantWithComponents,
  reserveVariantWithComponents,
  sellableQuantity,
} from "./bundles";
import { ShopValidationError } from "./service";

// ─── Constants ──────────────────────────────────────────────

/** 15 minutes in milliseconds — the reservation TTL from checkout-start. */
export const RESERVATION_TTL_MS = 15 * 60 * 1000;

/** 30 days in milliseconds — cart abandonment threshold. */
export const CART_ABANDONMENT_MS = 30 * 24 * 60 * 60 * 1000;

/**
 * How long one checkout/start request may hold an OPEN cart's checkout
 * claim (see startCheckout). Far longer than the reservation loop takes;
 * only a crashed request ever runs into it, and then the next attempt
 * may take over.
 */
export const CHECKOUT_CLAIM_LEASE_MS = 60 * 1000;

// ─── Errors ─────────────────────────────────────────────────

export class CartError extends Error {
  readonly code = "CART_ERROR";
  constructor(
    message: string,
    public readonly reason:
      | "CART_NOT_FOUND"
      | "CART_LOCKED"
      | "VARIANT_UNAVAILABLE"
      | "OUT_OF_STOCK"
      | "MAX_QUANTITY_EXCEEDED"
      /** A line's price moved since it was added; snapshots refreshed. */
      | "PRICE_CHANGED"
      /** 0072: a free gift's quantity is set by its promotion. */
      | "GIFT_LINE",
    public readonly cartItemId?: string,
    /** OUT_OF_STOCK only: how many units can still be bought. */
    public readonly available?: number,
  ) {
    super(message);
    this.name = "CartError";
  }
}

// ─── Service ────────────────────────────────────────────────

export class CartService {
  private db: ReturnType<typeof drizzle>;

  constructor(private readonly d1: D1Database) {
    this.db = drizzle(d1);
  }

  private nowIso() {
    return new Date().toISOString();
  }

  /**
   * The open cart for a session, or null — never writes a row. For GET
   * handlers and page loads (cart badge, cart page, checkout page,
   * shipping quotes): a crawler or a cookieless visitor must not cost a
   * D1 insert per request.
   *
   * `userId` follows ensureCart's rules: a cart bound to a DIFFERENT
   * account than the requester (or bound to an account while the
   * requester is signed out, `null`) is not theirs and reads as no cart.
   * `undefined` skips the ownership check.
   */
  async findCart(input: {
    sessionId: string;
    userId?: string | null;
  }): Promise<ShopCart | null> {
    const existing = await this.selectOpenCart(input.sessionId);
    if (!existing) return null;
    return this.belongsToRequester(existing, input.userId) ? existing : null;
  }

  private selectOpenCart(sessionId: string) {
    return this.db
      .select()
      .from(shopCarts)
      .where(
        and(eq(shopCarts.sessionId, sessionId), eq(shopCarts.status, "open")),
      )
      .limit(1)
      .get();
  }

  /**
   * May this requester use this cart? A guest cart (no user) is anyone's
   * on that browser — it gets upgraded on sign-in. A cart bound to an
   * account is only that account's: after a sign-out, or when someone
   * else signs in on the same browser, it must not be reused — the next
   * order would be attributed to (and viewable by) the first account.
   */
  private belongsToRequester(
    cart: ShopCart,
    userId: string | null | undefined,
  ): boolean {
    if (userId === undefined || !cart.userId) return true;
    return cart.userId === userId;
  }

  /**
   * Get the open cart for a session, creating one lazily. Idempotent
   * — safe to call on every write request. If a `userId` is supplied
   * and the cart's userId is null (guest), upgrades the cart to the
   * user. If the cart belongs to another account — or to an account
   * while the requester is signed out (`userId: null`) — that cart is
   * set aside (session re-pointed to a per-cart tombstone, items kept)
   * and a fresh cart is started. Pass `userId: undefined` only where the
   * requester's identity is genuinely unknown.
   */
  async ensureCart(input: {
    sessionId: string;
    userId?: string | null;
  }): Promise<ShopCart> {
    const existing = await this.selectOpenCart(input.sessionId);
    if (existing) {
      if (!this.belongsToRequester(existing, input.userId)) {
        // Same supersede-by-rename as #154: frees the (session, 'open')
        // slot without touching the old cart's items.
        await this.db
          .update(shopCarts)
          .set({
            sessionId: `superseded:${existing.id}`,
            previousSessionId: existing.previousSessionId ?? existing.sessionId,
            updatedAt: this.nowIso(),
          })
          .where(
            and(
              eq(shopCarts.id, existing.id),
              eq(shopCarts.sessionId, existing.sessionId),
            ),
          );
      } else {
        if (input.userId && !existing.userId) {
          await this.db
            .update(shopCarts)
            .set({ userId: input.userId, updatedAt: this.nowIso() })
            .where(
              and(eq(shopCarts.id, existing.id), isNull(shopCarts.userId)),
            );
          return { ...existing, userId: input.userId };
        }
        return existing;
      }
    }

    const id = nanoid();
    const now = this.nowIso();
    const row = {
      id,
      userId: input.userId ?? null,
      sessionId: input.sessionId,
      previousSessionId: null,
      email: null,
      status: "open" as const,
      checkoutStartedAt: null,
      discountCode: null,
      recoveryEmailSentAt: null,
      declinedGiftsJson: null,
      attributionJson: null,
      createdAt: now,
      updatedAt: now,
    };
    try {
      await this.db.insert(shopCarts).values(row);
    } catch (err) {
      // Two first requests of one session racing: the UNIQUE (session,
      // status) index lets one insert win — use the winner's cart.
      const msg = dbErrorMessage(err);
      if (msg.includes("UNIQUE")) {
        const winner = await this.selectOpenCart(input.sessionId);
        if (winner && this.belongsToRequester(winner, input.userId)) {
          return winner;
        }
      }
      throw err;
    }
    return row;
  }

  /**
   * List cart items with the context needed to render the cart UI:
   * variant title, product slug, current price (for delta detection),
   * available stock.
   *
   * `locale` picks the product title's language (v5.1 SF-03: the Thai
   * cart used to read in English); a product without a title in that
   * locale falls back to English, then to its slug.
   */
  async listCartItems(
    cartId: string,
    locale: string = "en",
  ): Promise<ShopCartItemWithContext[]> {
    const items = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, cartId))
      .all();
    if (items.length === 0) return [];

    const variantIds = items.map((i) => i.variantId);

    const variants = await this.db
      .select()
      .from(shopProductVariants)
      .where(inArray(shopProductVariants.id, variantIds))
      .all();
    const variantById = new Map(variants.map((v) => [v.id, v]));

    const productIds = Array.from(new Set(variants.map((v) => v.productId)));
    const products = await this.db
      .select()
      .from(shopProducts)
      .where(inArray(shopProducts.id, productIds))
      .all();
    const productById = new Map(products.map((p) => [p.id, p]));

    const locs = await this.db
      .select()
      .from(shopProductLocalizations)
      .where(
        and(
          inArray(shopProductLocalizations.productId, productIds),
          inArray(
            shopProductLocalizations.locale,
            Array.from(new Set([locale, "en"])),
          ),
        ),
      )
      .all();
    const titleIn = (loc: string) =>
      new Map(
        locs
          .filter((l) => l.locale === loc && l.title?.trim())
          .map((l) => [l.productId, l.title]),
      );
    const localTitleByProduct = titleIn(locale);
    const enTitleByProduct = titleIn("en");

    const inventoryItems = await this.db
      .select()
      .from(shopInventoryItems)
      .where(inArray(shopInventoryItems.variantId, variantIds))
      .all();
    const itemByVariant = new Map(inventoryItems.map((i) => [i.variantId, i]));

    const levels = inventoryItems.length
      ? await this.db
          .select()
          .from(shopInventoryLevels)
          .where(
            inArray(
              shopInventoryLevels.itemId,
              inventoryItems.map((i) => i.id),
            ),
          )
          .all()
      : [];
    const levelByItem = new Map(levels.map((l) => [l.itemId, l]));

    return items.map((ci) => {
      const v = variantById.get(ci.variantId);
      const p = v ? productById.get(v.productId) : null;
      const invItem = itemByVariant.get(ci.variantId);
      const level = invItem ? levelByItem.get(invItem.id) : null;
      const available = level ? Math.max(0, level.onHand - level.reserved) : 0;
      return {
        ...ci,
        variantTitle: v?.titleCached ?? "",
        variantSku: v?.sku ?? null,
        productSlug: p?.slug ?? "",
        productTitle: p
          ? (localTitleByProduct.get(p.id) ??
            enTitleByProduct.get(p.id) ??
            p.slug)
          : "",
        currentPriceSatang: v?.priceSatang ?? ci.priceSatangAtAdd,
        availableStock: available,
        sellsWithoutStock: invItem
          ? !invItem.tracked || Boolean(invItem.continueSellingWhenOutOfStock)
          : false,
        mediaId: v?.mediaId ?? p?.featuredMediaId ?? null,
      };
    });
  }

  /**
   * Subtotal + total weight for the cart — the two inputs the
   * shipping engine (quoteShipping) needs. Weight uses the variant's
   * current weightGrams (null = 0: an unweighed variant should not
   * block quoting; it just doesn't contribute to weight brackets).
   */
  async getCartShippingContext(cartId: string): Promise<{
    subtotalSatang: number;
    totalWeightGrams: number;
    itemCount: number;
    /**
     * True when any line (or, for a bundle, the bundle or any of its
     * components) has `requiresShipping` — the cart holds physical goods
     * and checkout must collect an address and charge shipping.
     */
    needsShipping: boolean;
  }> {
    const items = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, cartId))
      .all();
    if (items.length === 0) {
      return {
        subtotalSatang: 0,
        totalWeightGrams: 0,
        itemCount: 0,
        needsShipping: false,
      };
    }
    const variants = await this.db
      .select()
      .from(shopProductVariants)
      .where(
        inArray(
          shopProductVariants.id,
          items.map((i) => i.variantId),
        ),
      )
      .all();
    const weightByVariant = new Map(
      variants.map((v) => [v.id, v.weightGrams ?? 0]),
    );
    let subtotalSatang = 0;
    let totalWeightGrams = 0;
    let itemCount = 0;
    for (const item of items) {
      // 0072: a free gift nets to 0, so it never counts towards a
      // free-shipping threshold; its weight still ships.
      if (!item.isGift) subtotalSatang += item.priceSatangAtAdd * item.quantity;
      totalWeightGrams +=
        (weightByVariant.get(item.variantId) ?? 0) * item.quantity;
      itemCount += item.quantity;
    }
    let needsShipping = variants.some((v) => v.requiresShipping);
    if (!needsShipping) {
      const components = await this.bundleComponentVariants(
        variants.map((v) => v.id),
      );
      needsShipping = components.some((c) => c.requiresShipping);
    }
    return { subtotalSatang, totalWeightGrams, itemCount, needsShipping };
  }

  /** Component variants (+ their product status) of any bundle lines. */
  private async bundleComponentVariants(variantIds: readonly string[]) {
    const out: Array<{
      bundleVariantId: string;
      variantId: string;
      variantStatus: string;
      productStatus: string;
      requiresShipping: boolean;
    }> = [];
    for (const ids of chunk([...new Set(variantIds)])) {
      const rows = await this.db
        .select({
          bundleVariantId: shopBundleComponents.bundleVariantId,
          variantId: shopProductVariants.id,
          // Aliased: both tables call the column `status`, and drivers
          // that key rows by column name would collapse the two.
          variantStatus: sql<string>`${shopProductVariants.status}`.as(
            "variant_status",
          ),
          productStatus: sql<string>`${shopProducts.status}`.as(
            "product_status",
          ),
          requiresShipping: shopProductVariants.requiresShipping,
        })
        .from(shopBundleComponents)
        .innerJoin(
          shopProductVariants,
          eq(shopProductVariants.id, shopBundleComponents.componentVariantId),
        )
        .innerJoin(
          shopProducts,
          eq(shopProducts.id, shopProductVariants.productId),
        )
        .where(inArray(shopBundleComponents.bundleVariantId, ids))
        .all();
      out.push(...rows);
    }
    return out;
  }

  /**
   * Can this variant be sold right now? Both the variant AND its product
   * must be `active` — archiving (or still drafting) a product withdraws
   * it even though its variants stay `active` — and, for a bundle, every
   * component's variant and product too.
   */
  private async purchasableVariantIds(
    variantIds: readonly string[],
  ): Promise<Set<string>> {
    const ids = [...new Set(variantIds)];
    const ok = new Set<string>();
    for (const part of chunk(ids)) {
      const rows = await this.db
        .select({
          id: shopProductVariants.id,
          variantStatus: sql<string>`${shopProductVariants.status}`.as(
            "variant_status",
          ),
          productStatus: sql<string>`${shopProducts.status}`.as(
            "product_status",
          ),
        })
        .from(shopProductVariants)
        .innerJoin(
          shopProducts,
          eq(shopProducts.id, shopProductVariants.productId),
        )
        .where(inArray(shopProductVariants.id, part))
        .all();
      for (const r of rows) {
        if (r.variantStatus === "active" && r.productStatus === "active") {
          ok.add(r.id);
        }
      }
    }
    for (const c of await this.bundleComponentVariants([...ok])) {
      if (c.variantStatus !== "active" || c.productStatus !== "active") {
        ok.delete(c.bundleVariantId);
      }
    }
    return ok;
  }

  /**
   * Pre-checkout validation, run before anything is priced:
   *   - every line must still be purchasable (VARIANT_UNAVAILABLE names
   *     the first line that is not);
   *   - every line's price snapshot must match the variant's CURRENT
   *     price. Stale snapshots are refreshed to the current price and
   *     the call throws PRICE_CHANGED — the customer reviews the new
   *     total and submits again. A cart can live 30 days; without this a
   *     sale price (or an admin's typo price) stayed chargeable that
   *     long.
   *
   * Returns the lines that changed (empty when none) only via the
   * error; on success the cart is safe to price from its snapshots.
   */
  async assertReadyForCheckout(cartId: string): Promise<void> {
    const items = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, cartId))
      .all();
    if (items.length === 0) return;
    const purchasable = await this.purchasableVariantIds(
      items.map((i) => i.variantId),
    );
    const unavailable = items.find((i) => !purchasable.has(i.variantId));
    if (unavailable) {
      throw new CartError(
        "An item in your cart is no longer available — remove it to continue",
        "VARIANT_UNAVAILABLE",
        unavailable.id,
      );
    }
    const variants = await this.db
      .select({
        id: shopProductVariants.id,
        priceSatang: shopProductVariants.priceSatang,
      })
      .from(shopProductVariants)
      .where(
        inArray(
          shopProductVariants.id,
          items.map((i) => i.variantId),
        ),
      )
      .all();
    const priceById = new Map(variants.map((v) => [v.id, v.priceSatang]));
    let changed: string | undefined;
    for (const item of items) {
      const current = priceById.get(item.variantId);
      if (current === undefined || current === item.priceSatangAtAdd) continue;
      await this.db
        .update(shopCartItems)
        .set({ priceSatangAtAdd: current })
        .where(eq(shopCartItems.id, item.id));
      changed ??= item.id;
    }
    if (changed) {
      throw new CartError(
        "Prices in your cart have changed — review the new total and place the order again",
        "PRICE_CHANGED",
        changed,
      );
    }
  }

  /**
   * Add or update a line item. If the (cart, variant) combination
   * already exists, quantities add (not replace) — matches Shopify's
   * addToCart semantics. To set an exact quantity, use setQuantity().
   */
  async addItem(input: {
    cartId: string;
    variantId: string;
    quantity: number;
  }): Promise<ShopCartItem> {
    if (input.quantity <= 0 || !Number.isInteger(input.quantity)) {
      throw new ShopValidationError(
        `quantity must be a positive integer, got ${input.quantity}`,
        "quantity",
      );
    }
    if (input.quantity > 999) {
      throw new CartError(
        "Quantity per line item is capped at 999",
        "MAX_QUANTITY_EXCEEDED",
      );
    }

    const cart = await this.db
      .select()
      .from(shopCarts)
      .where(eq(shopCarts.id, input.cartId))
      .limit(1)
      .get();
    if (!cart) throw new CartError("Cart not found", "CART_NOT_FOUND");
    if (cart.status !== "open") {
      throw new CartError(
        `Cart is ${cart.status} — add items to a new cart instead`,
        "CART_LOCKED",
      );
    }

    const variant = await this.db
      .select()
      .from(shopProductVariants)
      .where(eq(shopProductVariants.id, input.variantId))
      .limit(1)
      .get();
    if (
      !variant ||
      variant.status !== "active" ||
      !(await this.purchasableVariantIds([variant.id])).has(variant.id)
    ) {
      throw new CartError(
        `Variant ${input.variantId} is unavailable`,
        "VARIANT_UNAVAILABLE",
      );
    }

    // Deduplicate: existing line for this variant gets its quantity
    // bumped rather than a second row inserted. A gift line (0072) is
    // never merged into: the bought units are a line of their own.
    const existing = await this.db
      .select()
      .from(shopCartItems)
      .where(
        and(
          eq(shopCartItems.cartId, input.cartId),
          eq(shopCartItems.variantId, input.variantId),
          eq(shopCartItems.isGift, false),
        ),
      )
      .limit(1)
      .get();

    // #215: the line's FINAL quantity must be sellable. Checking only the
    // amount being added let "+1" five times oversell a stock of three.
    await this.assertSellable(
      input.variantId,
      (existing?.quantity ?? 0) + input.quantity,
      existing?.id,
    );

    const now = this.nowIso();
    if (existing) {
      const newQty = existing.quantity + input.quantity;
      if (newQty > 999) {
        throw new CartError(
          "Quantity per line item is capped at 999",
          "MAX_QUANTITY_EXCEEDED",
        );
      }
      // The bumped line is re-snapshotted at the CURRENT price: units
      // added today must not inherit a price from weeks ago.
      await this.db
        .update(shopCartItems)
        .set({ quantity: newQty, priceSatangAtAdd: variant.priceSatang })
        .where(eq(shopCartItems.id, existing.id));
      await this.db
        .update(shopCarts)
        .set({ updatedAt: now })
        .where(eq(shopCarts.id, cart.id));
      return {
        ...existing,
        quantity: newQty,
        priceSatangAtAdd: variant.priceSatang,
      };
    }

    const row: ShopCartItem = {
      id: nanoid(),
      cartId: input.cartId,
      variantId: input.variantId,
      quantity: input.quantity,
      priceSatangAtAdd: variant.priceSatang,
      addedAt: now,
      isGift: false,
      giftDiscountId: null,
    };
    await this.db.insert(shopCartItems).values(row);
    await this.db
      .update(shopCarts)
      .set({ updatedAt: now })
      .where(eq(shopCarts.id, cart.id));
    return row;
  }

  async setQuantity(input: {
    cartId: string;
    cartItemId: string;
    quantity: number;
  }): Promise<ShopCartItem | null> {
    if (input.quantity < 0 || !Number.isInteger(input.quantity)) {
      throw new ShopValidationError(
        `quantity must be a non-negative integer, got ${input.quantity}`,
        "quantity",
      );
    }
    if (input.quantity === 0) {
      await this.removeItem({
        cartId: input.cartId,
        cartItemId: input.cartItemId,
      });
      return null;
    }
    if (input.quantity > 999) {
      throw new CartError(
        "Quantity per line item is capped at 999",
        "MAX_QUANTITY_EXCEEDED",
      );
    }
    const line = await this.db
      .select()
      .from(shopCartItems)
      .where(
        and(
          eq(shopCartItems.id, input.cartItemId),
          eq(shopCartItems.cartId, input.cartId),
        ),
      )
      .limit(1)
      .get();
    // 0072: a gift line's quantity is the promotion's, not the shopper's.
    if (line?.isGift) {
      throw new CartError(
        "A free gift's quantity can't be changed",
        "GIFT_LINE",
        line.id,
      );
    }
    // #215: raising a line past what's in stock is refused. Lowering is
    // always allowed — stock may have dropped below what the cart holds,
    // and the customer must be able to come back down to it.
    if (line && input.quantity > line.quantity) {
      await this.assertSellable(line.variantId, input.quantity, line.id);
    }
    await this.db
      .update(shopCartItems)
      .set({ quantity: input.quantity })
      .where(
        and(
          eq(shopCartItems.id, input.cartItemId),
          eq(shopCartItems.cartId, input.cartId),
        ),
      );
    await this.db
      .update(shopCarts)
      .set({ updatedAt: this.nowIso() })
      .where(eq(shopCarts.id, input.cartId));
    const row = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.id, input.cartItemId))
      .limit(1)
      .get();
    return row ?? null;
  }

  /**
   * Tie the holds checkout just took to the order they became (0035),
   * so markPaid can tell a live hold from a lapsed one.
   */
  async linkHoldsToOrder(
    cartItemIds: readonly string[],
    orderId: string,
  ): Promise<void> {
    if (cartItemIds.length === 0) return;
    await this.db
      .update(shopInventoryReservations)
      .set({ orderId })
      .where(
        and(
          inArray(shopInventoryReservations.cartItemId, [...cartItemIds]),
          isNull(shopInventoryReservations.releasedAt),
          isNull(shopInventoryReservations.orderId),
        ),
      );
  }

  /**
   * Keep an order's live holds until at least `until` — called when a
   * charge is created, so stock stays held for as long as the customer
   * can actually pay (a QR lives 30 min, a payment link 60; a hold 15).
   * Never shortens a hold, and never revives a lapsed one.
   */
  async extendOrderHolds(orderId: string, until: Date): Promise<void> {
    const iso = until.toISOString();
    await this.db
      .update(shopInventoryReservations)
      .set({ expiresAt: iso })
      .where(
        and(
          eq(shopInventoryReservations.orderId, orderId),
          isNull(shopInventoryReservations.releasedAt),
          lt(shopInventoryReservations.expiresAt, iso),
        ),
      );
  }

  private async assertSellable(
    variantId: string,
    quantity: number,
    cartItemId?: string,
  ): Promise<void> {
    const sellable = await sellableQuantity(this.d1, variantId);
    if (sellable !== null && quantity > sellable) {
      throw new CartError(
        sellable === 0
          ? "This item is out of stock"
          : `Only ${sellable} left in stock`,
        "OUT_OF_STOCK",
        cartItemId,
        sellable,
      );
    }
  }

  async removeItem(input: {
    cartId: string;
    cartItemId: string;
  }): Promise<void> {
    // 0072: removing a gift line declines that gift for this cart, so
    // pricing doesn't put it straight back.
    const line = await this.db
      .select({
        isGift: shopCartItems.isGift,
        giftDiscountId: shopCartItems.giftDiscountId,
      })
      .from(shopCartItems)
      .where(
        and(
          eq(shopCartItems.id, input.cartItemId),
          eq(shopCartItems.cartId, input.cartId),
        ),
      )
      .limit(1)
      .get();
    if (line?.isGift && line.giftDiscountId) {
      await this.d1
        .prepare(
          `UPDATE shop_carts SET declined_gifts_json = json_insert(
             COALESCE(declined_gifts_json, '[]'), '$[#]', ?2)
           WHERE id = ?1 AND NOT EXISTS (
             SELECT 1 FROM json_each(COALESCE(declined_gifts_json, '[]')) WHERE value = ?2)`,
        )
        .bind(input.cartId, line.giftDiscountId)
        .run();
    }
    await this.db
      .delete(shopCartItems)
      .where(
        and(
          eq(shopCartItems.id, input.cartItemId),
          eq(shopCartItems.cartId, input.cartId),
        ),
      );
    await this.db
      .update(shopCarts)
      .set({ updatedAt: this.nowIso() })
      .where(eq(shopCarts.id, input.cartId));
  }

  /**
   * Flip an open cart to `checkout_started` and reserve inventory
   * for every line for 15 minutes. Atomic per-line: if any reserve
   * fails, all previously-reserved lines in this call are released.
   *
   * Concurrency: the cart is CLAIMED before anything is reserved, with a
   * conditional UPDATE (`... WHERE status = 'open' AND <no live claim>`,
   * checked via `meta.changes`). Two concurrent requests for one cart —
   * a double-clicked Pay button, two tabs — used to both pass a
   * read-then-check and both reserve; now exactly one wins and the other
   * gets CART_LOCKED. The claim lives on `checkout_started_at` while the
   * cart is still `open` (so a failed reservation simply drops the claim
   * and never has to flip the status back through the UNIQUE (session,
   * status) index), with a CHECKOUT_CLAIM_LEASE_MS lease so a crashed
   * request cannot wedge the cart.
   *
   * Returns the reservation records so the checkout page can display
   * "Reservation expires in 14:52" countdowns.
   */
  async startCheckout(input: { cartId: string; email: string }): Promise<{
    cart: ShopCart;
    reservations: Array<{
      cartItemId: string;
      variantId: string;
      quantity: number;
      expiresAt: string;
    }>;
  }> {
    const cart = await this.db
      .select()
      .from(shopCarts)
      .where(eq(shopCarts.id, input.cartId))
      .limit(1)
      .get();
    if (!cart) throw new CartError("Cart not found", "CART_NOT_FOUND");
    if (cart.status !== "open") {
      throw new CartError(`Cart is already ${cart.status}`, "CART_LOCKED");
    }

    const now = new Date();
    const nowIso = now.toISOString();
    const staleClaim = new Date(
      now.getTime() - CHECKOUT_CLAIM_LEASE_MS,
    ).toISOString();
    const claim = await this.d1
      .prepare(
        `UPDATE shop_carts
         SET checkout_started_at = ?2, updated_at = ?2
         WHERE id = ?1 AND status = 'open'
           AND (checkout_started_at IS NULL OR checkout_started_at < ?3)`,
      )
      .bind(input.cartId, nowIso, staleClaim)
      .run();
    if (((claim.meta as { changes?: number })?.changes ?? 0) !== 1) {
      throw new CartError(
        "Checkout is already in progress for this cart",
        "CART_LOCKED",
      );
    }
    const dropClaim = async () => {
      try {
        await this.d1
          .prepare(
            `UPDATE shop_carts SET checkout_started_at = NULL
             WHERE id = ?1 AND status = 'open' AND checkout_started_at = ?2`,
          )
          .bind(input.cartId, nowIso)
          .run();
      } catch {
        /* the lease expires on its own */
      }
    };

    const items = await this.db
      .select()
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, input.cartId))
      .all();
    if (items.length === 0) {
      await dropClaim();
      throw new ShopValidationError("Cart is empty", "cart");
    }
    // Re-checked under the claim: a product archived since the page
    // loaded must not be reserved and sold.
    const purchasable = await this.purchasableVariantIds(
      items.map((i) => i.variantId),
    );
    const unavailable = items.find((i) => !purchasable.has(i.variantId));
    if (unavailable) {
      await dropClaim();
      throw new CartError(
        "An item in your cart is no longer available — remove it to continue",
        "VARIANT_UNAVAILABLE",
        unavailable.id,
      );
    }

    // Try to reserve every line. Track successes so we can roll back
    // on the first failure — atomic-per-cart even though the underlying
    // reserves are per-line.
    const expiresAt = new Date(
      now.getTime() + RESERVATION_TTL_MS,
    ).toISOString();
    const reservationInserts: Array<{
      id: string;
      cartItemId: string;
      variantId: string;
      quantity: number;
      reservedAt: string;
      expiresAt: string;
      releasedAt: null;
      releaseReason: null;
    }> = [];
    const rolledBack: Array<{ variantId: string; quantity: number }> = [];
    const rollback = async () => {
      for (const back of rolledBack) {
        try {
          await releaseVariantWithComponents(
            this.d1,
            back.variantId,
            back.quantity,
          );
        } catch {
          /* best-effort rollback */
        }
      }
    };

    try {
      for (const item of items) {
        const outcome = await reserveVariantWithComponents(
          this.d1,
          item.variantId,
          item.quantity,
        );
        if (!outcome.ok) {
          if (outcome.reason === "NOT_TRACKED") {
            // Untracked stock: no reservation needed, but still record
            // the ledger row so accounting downstream is uniform.
            reservationInserts.push({
              id: nanoid(),
              cartItemId: item.id,
              variantId: item.variantId,
              quantity: item.quantity,
              reservedAt: nowIso,
              expiresAt,
              releasedAt: null,
              releaseReason: null,
            });
            continue;
          }
          throw new CartError(
            `Line ${item.id} could not be reserved: ${outcome.reason}`,
            "OUT_OF_STOCK",
            item.id,
          );
        }
        rolledBack.push({
          variantId: item.variantId,
          quantity: item.quantity,
        });
        reservationInserts.push({
          id: nanoid(),
          cartItemId: item.id,
          variantId: item.variantId,
          quantity: item.quantity,
          reservedAt: nowIso,
          expiresAt,
          releasedAt: null,
          releaseReason: null,
        });
      }
    } catch (err) {
      await rollback();
      await dropClaim();
      throw err;
    }

    // Persist the ledger + flip the cart status. Sequential is fine
    // (single Worker request); a full D1 batch is a v3.2 refinement
    // if this becomes a hot path.
    await this.db.insert(shopInventoryReservations).values(reservationInserts);

    // #154: the UNIQUE (session_id, status) index means a leftover
    // `checkout_started` cart from a dead checkout would make the flip
    // below throw a raw D1 UNIQUE violation — an opaque 500 on every
    // retry, forever, for that session. Supersede-by-rename: move the
    // stale cart's session_id to a tombstone that can never collide
    // (`superseded:<cartId>` is unique because the cart id is), and
    // preserve the original in previous_session_id so support can
    // still trace the cart back to its session. A rename frees the
    // (session, status) slot; flipping its status instead could just
    // collide with a third cart.
    const staleCheckout = await this.db
      .select()
      .from(shopCarts)
      .where(
        and(
          eq(shopCarts.sessionId, cart.sessionId),
          eq(shopCarts.status, "checkout_started"),
          ne(shopCarts.id, input.cartId),
        ),
      )
      .limit(1)
      .get();
    if (staleCheckout) {
      await this.db
        .update(shopCarts)
        .set({
          sessionId: `superseded:${staleCheckout.id}`,
          previousSessionId:
            staleCheckout.previousSessionId ?? staleCheckout.sessionId,
          updatedAt: nowIso,
        })
        .where(eq(shopCarts.id, staleCheckout.id));
    }
    // The flip is conditional on still owning the claim; losing it (only
    // possible past the lease) means another request owns this cart now.
    const flip = await this.d1
      .prepare(
        `UPDATE shop_carts
         SET status = 'checkout_started', email = ?2, updated_at = ?3
         WHERE id = ?1 AND status = 'open' AND checkout_started_at = ?3`,
      )
      .bind(input.cartId, input.email, nowIso)
      .run();
    if (((flip.meta as { changes?: number })?.changes ?? 0) !== 1) {
      await rollback();
      await this.db
        .update(shopInventoryReservations)
        .set({ releasedAt: nowIso, releaseReason: "released" })
        .where(
          inArray(
            shopInventoryReservations.id,
            reservationInserts.map((r) => r.id),
          ),
        );
      throw new CartError(
        "Checkout is already in progress for this cart",
        "CART_LOCKED",
      );
    }

    return {
      cart: {
        ...cart,
        status: "checkout_started",
        email: input.email,
        checkoutStartedAt: nowIso,
        updatedAt: nowIso,
      },
      reservations: reservationInserts.map((r) => ({
        cartItemId: r.cartItemId,
        variantId: r.variantId,
        quantity: r.quantity,
        expiresAt: r.expiresAt,
      })),
    };
  }

  /**
   * Undo a startCheckout whose order could not be created (a price
   * moved, the discount's last use went elsewhere, a write failed):
   * release this cart's live, not-yet-ordered holds and put the cart
   * back to `open` so the customer can simply try again. Each hold is
   * released through a CAS on its ledger row, so the sweep and this path
   * can never both give the same units back.
   */
  async abortCheckout(cartId: string): Promise<void> {
    const nowIso = this.nowIso();
    const itemIds = (
      await this.db
        .select({ id: shopCartItems.id })
        .from(shopCartItems)
        .where(eq(shopCartItems.cartId, cartId))
        .all()
    ).map((r) => r.id);
    const holds = itemIds.length
      ? await this.db
          .select()
          .from(shopInventoryReservations)
          .where(
            and(
              inArray(shopInventoryReservations.cartItemId, itemIds),
              isNull(shopInventoryReservations.releasedAt),
              isNull(shopInventoryReservations.orderId),
            ),
          )
          .all()
      : [];
    for (const hold of holds) {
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
        /* nothing was held */
      }
    }
    try {
      await this.d1
        .prepare(
          `UPDATE shop_carts
           SET status = 'open', checkout_started_at = NULL, updated_at = ?2
           WHERE id = ?1 AND status = 'checkout_started'`,
        )
        .bind(cartId, nowIso)
        .run();
    } catch (err) {
      // The session already started a new open cart (an add-to-cart
      // landed meanwhile): retire this one instead of colliding.
      const msg = dbErrorMessage(err);
      if (!msg.includes("UNIQUE")) throw err;
      await this.d1
        .prepare(
          `UPDATE shop_carts
           SET status = 'expired', previous_session_id = COALESCE(previous_session_id, session_id),
               session_id = 'superseded:' || id, updated_at = ?2
           WHERE id = ?1 AND status = 'checkout_started'`,
        )
        .bind(cartId, nowIso)
        .run();
    }
  }

  /**
   * Make sure a pending order still holds its stock before a new charge
   * is created for it (/checkout/pay). A hold that lapsed (the sweep
   * gave the units back after 15 minutes) is re-taken through the same
   * oversell-safe CAS as checkout; when the units are gone the call
   * reports OUT_OF_STOCK instead of letting the customer pay for stock
   * that was sold to someone else.
   *
   * Each lapsed line is claimed with ONE conditional INSERT (a new live
   * ledger row only `WHERE NOT EXISTS` a live one for that line), so two
   * concurrent /pay calls cannot both re-reserve the same line.
   *
   * Orders from before 0035 (no linked holds) are left alone.
   */
  async reacquireOrderHolds(
    orderId: string,
    now: Date = new Date(),
  ): Promise<
    | { ok: true; reacquired: number }
    | { ok: false; reason: "OUT_OF_STOCK"; variantId: string }
  > {
    const holds = await this.db
      .select()
      .from(shopInventoryReservations)
      .where(eq(shopInventoryReservations.orderId, orderId))
      .all();
    if (holds.length === 0) return { ok: true, reacquired: 0 };

    const byLine = new Map<string, typeof holds>();
    for (const h of holds) {
      byLine.set(h.cartItemId, [...(byLine.get(h.cartItemId) ?? []), h]);
    }
    const nowIso = now.toISOString();
    const expiresAt = new Date(
      now.getTime() + RESERVATION_TTL_MS,
    ).toISOString();
    let reacquired = 0;
    for (const [cartItemId, rows] of byLine) {
      if (rows.some((r) => r.releasedAt === null)) continue;
      if (rows.some((r) => r.releaseReason === "committed")) continue;
      const lapsed = rows[rows.length - 1];
      const id = nanoid();
      const claim = await this.d1
        .prepare(
          `INSERT INTO shop_inventory_reservations
             (id, cart_item_id, variant_id, quantity, reserved_at, expires_at, order_id)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7
           WHERE NOT EXISTS (
             SELECT 1 FROM shop_inventory_reservations
             WHERE order_id = ?7 AND cart_item_id = ?2 AND released_at IS NULL
           )`,
        )
        .bind(
          id,
          cartItemId,
          lapsed.variantId,
          lapsed.quantity,
          nowIso,
          expiresAt,
          orderId,
        )
        .run();
      if (((claim.meta as { changes?: number })?.changes ?? 0) === 0) continue;
      const outcome = await reserveVariantWithComponents(
        this.d1,
        lapsed.variantId,
        lapsed.quantity,
      );
      if (!outcome.ok && outcome.reason !== "NOT_TRACKED") {
        await this.db
          .update(shopInventoryReservations)
          .set({ releasedAt: nowIso, releaseReason: "released" })
          .where(eq(shopInventoryReservations.id, id));
        return {
          ok: false,
          reason: "OUT_OF_STOCK",
          variantId: lapsed.variantId,
        };
      }
      reacquired++;
    }
    return { ok: true, reacquired };
  }

  /**
   * Sweep expired reservations. Called by the scheduled Worker cron
   * every minute. Returns the number of reservations released.
   *
   * A reservation is expired when:
   *   - `released_at IS NULL` (still active)
   *   - `expires_at < now`
   *
   * The sweep calls releaseVariant() for each row, then marks the
   * ledger row with release_reason='expired' and releasedAt=now.
   *
   * Idempotent — a second sweep in the same window is a no-op.
   */
  async sweepExpiredReservations(now: Date = new Date()): Promise<number> {
    const nowIso = now.toISOString();
    const expired = await this.db
      .select()
      .from(shopInventoryReservations)
      .where(
        and(
          isNull(shopInventoryReservations.releasedAt),
          lt(shopInventoryReservations.expiresAt, nowIso),
        ),
      )
      .all();

    let released = 0;
    for (const r of expired) {
      // Mark the ledger row FIRST, conditionally: only the writer that
      // flips released_at gives the units back, so a payment committing
      // this hold (or a cancel releasing it) at the same moment can
      // never double-move the stock.
      const claim = await this.d1
        .prepare(
          `UPDATE shop_inventory_reservations
           SET released_at = ?2, release_reason = 'expired'
           WHERE id = ?1 AND released_at IS NULL`,
        )
        .bind(r.id, nowIso)
        .run();
      if (((claim.meta as { changes?: number })?.changes ?? 0) === 0) continue;
      try {
        await releaseVariantWithComponents(this.d1, r.variantId, r.quantity);
        released++;
      } catch {
        // Reservation refers to a deleted variant — the ledger row is
        // already marked, so we don't retry forever.
      }
    }

    // Also flip carts whose checkout_started is older than the TTL to
    // 'expired' status so a re-visit from the same session starts a
    // fresh cart. Cart items are preserved (only the status changes)
    // so the customer can still see what they lost.
    //
    // #154: this flip has the same UNIQUE (session_id, status) hazard
    // as startCheckout — a session that already owns an `expired` cart
    // plus a newly-stale `checkout_started` one would make a bulk
    // status-flip violate the index and abort the whole sweep run. So
    // each cart is expired one at a time, and its session_id is moved
    // to the per-cart `superseded:<cartId>` tombstone (original kept
    // in previous_session_id). Tombstoned session ids are unique per
    // cart, so the (session, 'expired') slot can never collide.
    const cutoff = new Date(now.getTime() - RESERVATION_TTL_MS).toISOString();
    const staleCarts = await this.db
      .select()
      .from(shopCarts)
      .where(
        and(
          eq(shopCarts.status, "checkout_started"),
          lt(shopCarts.checkoutStartedAt, cutoff),
        ),
      )
      .all();
    for (const cart of staleCarts) {
      // Already tombstoned (superseded by a checkout retry) — its
      // session_id is unique to this cart, so the flip cannot collide.
      const tombstoned = cart.sessionId.startsWith("superseded:");
      await this.db
        .update(shopCarts)
        .set({
          status: "expired",
          updatedAt: nowIso,
          ...(tombstoned
            ? {}
            : {
                sessionId: `superseded:${cart.id}`,
                previousSessionId: cart.previousSessionId ?? cart.sessionId,
              }),
        })
        .where(eq(shopCarts.id, cart.id));
    }

    return released;
  }

  /**
   * Sweep 30-day-old open carts to `abandoned`. Called by the same
   * cron. Cart_items are NOT deleted — the abandoned-cart email flow
   * in v3.4 walks these to build the recovery URL.
   */
  async sweepAbandonedCarts(now: Date = new Date()): Promise<number> {
    const nowIso = now.toISOString();
    const cutoff = new Date(now.getTime() - CART_ABANDONMENT_MS).toISOString();
    const result = await this.d1
      .prepare(
        `UPDATE shop_carts
         SET status = 'abandoned', updated_at = ?1
         WHERE status = 'open' AND updated_at < ?2`,
      )
      .bind(nowIso, cutoff)
      .run();
    return (result.meta as { changes?: number })?.changes ?? 0;
  }

  /**
   * Carts eligible for a recovery email: a checkout the customer started
   * (so an email was captured) that lapsed unpaid — status `expired`,
   * meaning its stock holds are already released — idle for
   * `idleWindowMs`, not older than `maxAgeMs`, never emailed, with items,
   * and with no paid order for the same email since the checkout began
   * (the customer may have bought in another cart).
   *
   * Open carts never carry an email (it is captured at checkout start,
   * which moves the cart out of `open`), so they are not candidates.
   * Ceiling: 50 per sweep, so a cold start does not burst the mailer.
   */
  async listCartsForRecoveryEmail(
    now: Date = new Date(),
    idleWindowMs = 24 * 60 * 60 * 1000,
    maxAgeMs = 7 * 24 * 60 * 60 * 1000,
  ): Promise<
    Array<{
      cartId: string;
      email: string;
      items: ShopCartItemWithContext[];
      subtotalSatang: number;
    }>
  > {
    const cutoff = new Date(now.getTime() - idleWindowMs).toISOString();
    const oldest = new Date(now.getTime() - maxAgeMs).toISOString();
    const { results: rows } = await this.d1
      .prepare(
        `SELECT c.id AS id, c.email AS email
         FROM shop_carts c
         WHERE c.status = 'expired'
           AND c.email IS NOT NULL
           AND c.recovery_email_sent_at IS NULL
           AND c.updated_at < ?1
           AND c.updated_at >= ?2
           AND NOT EXISTS (
             SELECT 1 FROM shop_orders o
             WHERE lower(o.email) = lower(c.email)
               AND o.financial_status IN ('paid', 'partially_refunded', 'refunded')
               AND o.created_at >= coalesce(c.checkout_started_at, c.created_at)
           )
         ORDER BY c.updated_at
         LIMIT 50`,
      )
      .bind(cutoff, oldest)
      .all<{ id: string; email: string }>();

    const eligible: Array<{
      cartId: string;
      email: string;
      items: ShopCartItemWithContext[];
      subtotalSatang: number;
    }> = [];
    for (const cart of rows ?? []) {
      const items = await this.listCartItems(cart.id);
      if (items.length === 0) continue;
      const subtotal = items.reduce(
        (sum, i) => sum + i.currentPriceSatang * i.quantity,
        0,
      );
      eligible.push({
        cartId: cart.id,
        email: cart.email,
        items,
        subtotalSatang: subtotal,
      });
    }
    return eligible;
  }

  /**
   * Whether `sourceCartId` can still be restored, WITHOUT claiming it.
   * The cart page's GET uses this to offer the restore; only the POST
   * that follows (a click) calls {@link restoreRecoveredCart}, which
   * re-checks atomically. Same conditions as that claim.
   */
  async isRecoveredCartRestorable(sourceCartId: string): Promise<boolean> {
    const row = await this.d1
      .prepare(
        `SELECT 1 AS ok FROM shop_carts
         WHERE id = ?1 AND status = 'expired'
           AND recovery_email_sent_at IS NOT NULL`,
      )
      .bind(sourceCartId)
      .first<{ ok: number }>();
    return !!row;
  }

  /**
   * Restore a recovered cart's items into `targetCartId` (the visitor's
   * own current cart). Single-use: the source cart is retired with a
   * conditional UPDATE first, so a second click — or a forwarded link —
   * restores nothing. The visitor never takes over the old cart or its
   * session; items are re-added at today's price, and lines that are no
   * longer purchasable are skipped. Returns the number of lines restored,
   * or null when the link was already used / the cart is not restorable.
   */
  async restoreRecoveredCart(
    sourceCartId: string,
    targetCartId: string,
    now: Date = new Date(),
  ): Promise<number | null> {
    if (sourceCartId === targetCartId) return null;
    const claim = await this.d1
      .prepare(
        `UPDATE shop_carts SET status = 'abandoned', updated_at = ?1
         WHERE id = ?2 AND status = 'expired'
           AND recovery_email_sent_at IS NOT NULL`,
      )
      .bind(now.toISOString(), sourceCartId)
      .run();
    if (((claim.meta as { changes?: number })?.changes ?? 0) === 0) {
      return null;
    }
    const items = await this.db
      .select({
        variantId: shopCartItems.variantId,
        quantity: shopCartItems.quantity,
      })
      .from(shopCartItems)
      .where(eq(shopCartItems.cartId, sourceCartId))
      .all();
    let restored = 0;
    for (const item of items) {
      try {
        await this.addItem({
          cartId: targetCartId,
          variantId: item.variantId,
          quantity: item.quantity,
        });
        restored++;
      } catch {
        // Discontinued, sold out or over the per-line cap — skip the
        // line rather than fail the whole restore.
      }
    }
    return restored;
  }

  /** Mark a cart's recovery email as sent so the sweep skips it next tick. */
  async markRecoveryEmailSent(
    cartId: string,
    sentAt: Date = new Date(),
  ): Promise<void> {
    await this.db
      .update(shopCarts)
      .set({ recoveryEmailSentAt: sentAt.toISOString() })
      .where(eq(shopCarts.id, cartId));
  }
}
