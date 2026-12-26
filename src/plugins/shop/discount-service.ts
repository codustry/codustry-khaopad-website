/**
 * Discount service — apply codes at checkout + record redemptions on
 * payment success.
 *
 * Flow:
 *   1. Customer types a code in the checkout UI → POST
 *      /api/shop/cart/discount validates it and stashes on the cart
 *      (persists in cart.discountCode, matching the v3.4 attribution
 *      overload; prefix disambiguates).
 *   2. /api/shop/checkout/start reads the cart's discountCode,
 *      validates again (window, per-customer cap, subtotal minimum),
 *      computes the discount amount, and stores it on the order row
 *      via `discountSatang` (existing column from v3.2).
 *   3. createFromCart RESERVES the redemption (0038) in the same
 *      statement that checks the caps — `reserveRedemption()` — so N
 *      concurrent unpaid checkouts cannot all claim a single-use code.
 *      A reserved row counts against `maxRedemptions` and
 *      `maxPerCustomer` exactly like a redeemed one.
 *   4. markPaid finalises it (`finalizeRedemption()`), for every
 *      payment provider; markCancelled / pending-order expiry release
 *      it (`releaseRedemption()`) so an abandoned checkout gives the
 *      code back.
 *
 * All validation errors return typed DiscountError so the UI can
 * surface a specific message ("code expired", "you've already used
 * this code", "minimum ฿500 order").
 *
 * 0052 (Promotions v2, step 1): typed codes live in
 * shop_discount_redeem_codes. A promotion row (shop_discount_codes) can
 * have one shared code or many personal codes, each with its own usage
 * limit, expiry and optional binding to a customer id, email or E.164
 * phone. Checkout looks codes up only there, so the AUTO-/SET- sentinel
 * codes on promotion rows can never be typed in.
 */
import { drizzle } from "drizzle-orm/d1";
import { and, eq, count } from "drizzle-orm";
import { nanoid } from "nanoid";
import { normalizePhone } from "$lib/shop/phone";
import { queueCentralFollowUp } from "./central-jobs";
import {
  shopDiscountCodes,
  shopDiscountRedeemCodes,
  shopDiscountRedemptions,
  type ShopDiscountCode,
  type ShopDiscountRedeemCode,
} from "./schema-discount";

export type DiscountApplyOutcome =
  | {
      ok: true;
      discount: ShopDiscountCode;
      amountSatang: number;
      /** True when the code zeroed the shipping line (`kind='free_shipping'`). */
      freeShipping: boolean;
      /**
       * 0052: the code to show and snapshot: the typed redeem code, or
       * the promotion's own `code` for an automatic discount (the
       * pre-0052 snapshot, unchanged).
       */
      code: string;
      /** 0052: the redeem code row matched; null for automatic discounts. */
      redeemCodeId: string | null;
    }
  | {
      ok: false;
      reason:
        | "NOT_FOUND"
        | "INACTIVE"
        | "NOT_STARTED"
        | "EXPIRED"
        | "MAX_REDEMPTIONS_HIT"
        | "MAX_PER_CUSTOMER_HIT"
        | "SUBTOTAL_TOO_LOW"
        /** 0052: the personal code's own expiry has passed. */
        | "CODE_EXPIRED"
        /** 0052: the code is bound to someone else (identity known). */
        | "NOT_YOUR_CODE";
      message: string;
    };

/** Cart-side context a discount is validated against. */
export type DiscountContext = {
  subtotalSatang: number;
  shippingSatang: number;
  /** For per-customer cap: sign-in id if present, else email, else phone. */
  userId?: string | null;
  userEmail?: string | null;
  /**
   * 0052: checkout phone, any common Thai format (normalised to E.164).
   * Third identity for per-customer caps and for phone-bound codes.
   */
  userPhone?: string | null;
};

/**
 * Look up a discount code by user-typed string + validate it against
 * the cart context. Does NOT record a redemption — the authoritative,
 * race-free cap check is `reserveRedemption()` at order creation; this
 * is the early, friendly answer for the cart page.
 *
 * 0052: the code is looked up in shop_discount_redeem_codes ONLY.
 * Automatic (AUTO-…) and unique-code (SET-…) promotions carry sentinel
 * codes that never appear there, so a sentinel can never be redeemed by
 * typing it in (a leaked sentinel would bypass the automatic
 * evaluation's best-of arbitration). This replaces the pre-0052
 * `method='code'` filter; every pre-0052 typed code was backfilled.
 */
export async function validateDiscount(
  d1: D1Database,
  input: { code: string } & DiscountContext,
): Promise<DiscountApplyOutcome> {
  const canonicalCode = input.code.trim().toUpperCase();
  if (!canonicalCode) {
    return { ok: false, reason: "NOT_FOUND", message: "Enter a code" };
  }
  const db = drizzle(d1);
  const rc = await db
    .select()
    .from(shopDiscountRedeemCodes)
    .where(eq(shopDiscountRedeemCodes.code, canonicalCode))
    .limit(1)
    .get();
  const discount = rc
    ? await db
        .select()
        .from(shopDiscountCodes)
        .where(eq(shopDiscountCodes.id, rc.discountId))
        .limit(1)
        .get()
    : undefined;
  if (!rc || !discount) {
    return { ok: false, reason: "NOT_FOUND", message: "Code not found" };
  }
  // 0071: promotions pushed through the Admin API (engine_version 2)
  // are evaluated by the promotions engine only; this v1 path never
  // applies them with v1 semantics.
  if (discount.engineVersion !== 1) {
    return { ok: false, reason: "NOT_FOUND", message: "Code not found" };
  }
  return evaluateDiscountAgainstContext(db, discount, input, rc);
}

/** Lower-case email, or null. */
function emailKey(email: string | null | undefined): string | null {
  return email?.trim().toLowerCase() || null;
}

/** True when the code carries any customer binding. */
export function isBoundCode(
  rc: Pick<
    ShopDiscountRedeemCode,
    "customerId" | "customerEmail" | "customerPhone"
  >,
): boolean {
  return Boolean(rc.customerId || rc.customerEmail || rc.customerPhone);
}

/**
 * Whether a checkout identity matches a code's binding. Any one match
 * passes (user id, lower-case email, E.164 phone). Returns null when
 * there is no identity at all yet (a guest on the cart page): the code
 * is accepted provisionally and re-checked at checkout start, where the
 * email is always known, and again inside the atomic reservation.
 */
export function bindingMatches(
  rc: Pick<
    ShopDiscountRedeemCode,
    "customerId" | "customerEmail" | "customerPhone"
  >,
  identity: Pick<DiscountContext, "userId" | "userEmail" | "userPhone">,
): boolean | null {
  if (!isBoundCode(rc)) return true;
  const userId = identity.userId ?? null;
  const email = emailKey(identity.userEmail);
  const phone = normalizePhone(identity.userPhone);
  if (!userId && !email && !phone) return null;
  return Boolean(
    (rc.customerId && userId && rc.customerId === userId) ||
    (rc.customerEmail && email && rc.customerEmail === email) ||
    (rc.customerPhone && phone && rc.customerPhone === phone),
  );
}

/**
 * Shared validation core (D3): window, redemption caps, minimum order,
 * amount computation. Used identically for typed codes and automatic
 * discounts — an automatic discount obeys the exact same rules, it
 * just skips the code-entry step.
 */
async function evaluateDiscountAgainstContext(
  db: ReturnType<typeof drizzle>,
  discount: ShopDiscountCode,
  input: DiscountContext,
  redeemCode?: ShopDiscountRedeemCode,
): Promise<DiscountApplyOutcome> {
  if (!discount.active) {
    return {
      ok: false,
      reason: "INACTIVE",
      message: "This code is no longer accepted",
    };
  }
  // 0052: a disabled code answers exactly like an unknown one, so the
  // code space can't be probed for codes that once existed.
  if (redeemCode && redeemCode.status !== "active") {
    return { ok: false, reason: "NOT_FOUND", message: "Code not found" };
  }

  const nowIso = new Date().toISOString();
  if (discount.startsAt && discount.startsAt > nowIso) {
    return {
      ok: false,
      reason: "NOT_STARTED",
      message: "This code isn't active yet",
    };
  }
  if (discount.endsAt && discount.endsAt < nowIso) {
    return {
      ok: false,
      reason: "EXPIRED",
      message: "This code has expired",
    };
  }
  if (redeemCode) {
    // Per-code expiry: valid while now < expires_at. The effective end
    // is min(promotion ends_at, code expires_at); the promotion's own
    // window was checked just above.
    if (redeemCode.expiresAt && redeemCode.expiresAt <= nowIso) {
      return {
        ok: false,
        reason: "CODE_EXPIRED",
        message: "This code has expired",
      };
    }
    if (bindingMatches(redeemCode, input) === false) {
      return {
        ok: false,
        reason: "NOT_YOUR_CODE",
        message: "This code belongs to another customer",
      };
    }
  }
  if (
    discount.minOrderSatang != null &&
    input.subtotalSatang < discount.minOrderSatang
  ) {
    return {
      ok: false,
      reason: "SUBTOTAL_TOO_LOW",
      message: `Minimum order is ฿${(discount.minOrderSatang / 100).toFixed(2)}`,
    };
  }

  if (discount.maxRedemptions != null) {
    const [row] = await db
      .select({ total: count() })
      .from(shopDiscountRedemptions)
      .where(eq(shopDiscountRedemptions.discountId, discount.id))
      .all();
    if ((row?.total ?? 0) >= discount.maxRedemptions) {
      return {
        ok: false,
        reason: "MAX_REDEMPTIONS_HIT",
        message: "This code has reached its redemption limit",
      };
    }
  }

  if (redeemCode?.maxUses != null) {
    // 0052: per-code limit (a personal single-use code). Counted on
    // every reserved or redeemed use of THIS code.
    const [row] = await db
      .select({ total: count() })
      .from(shopDiscountRedemptions)
      .where(eq(shopDiscountRedemptions.redeemCodeId, redeemCode.id))
      .all();
    if ((row?.total ?? 0) >= redeemCode.maxUses) {
      return {
        ok: false,
        reason: "MAX_REDEMPTIONS_HIT",
        message: "This code has reached its redemption limit",
      };
    }
  }

  if (discount.maxPerCustomer != null) {
    // Match by user id when available (signed-in), else by email
    // (guest), else (0052) by E.164 phone. This lets a guest and a
    // signed-in visitor share the same code without one blocking the
    // other, which is what Shopify Basic does too.
    // Email is lowercased on both sides — the redemption table stores
    // lowercase (see recordRedemption); comparing raw user input would
    // let `Foo@X.com` bypass a cap set against `foo@x.com`.
    const emailLower = input.userEmail?.toLowerCase() ?? null;
    const phone = normalizePhone(input.userPhone);
    const whereClause = input.userId
      ? and(
          eq(shopDiscountRedemptions.discountId, discount.id),
          eq(shopDiscountRedemptions.userId, input.userId),
        )
      : emailLower
        ? and(
            eq(shopDiscountRedemptions.discountId, discount.id),
            eq(shopDiscountRedemptions.userEmail, emailLower),
          )
        : phone
          ? and(
              eq(shopDiscountRedemptions.discountId, discount.id),
              eq(shopDiscountRedemptions.customerPhone, phone),
            )
          : null;
    if (whereClause) {
      const [row] = await db
        .select({ total: count() })
        .from(shopDiscountRedemptions)
        .where(whereClause)
        .all();
      if ((row?.total ?? 0) >= discount.maxPerCustomer) {
        return {
          ok: false,
          reason: "MAX_PER_CUSTOMER_HIT",
          message: "You've already used this code the maximum number of times",
        };
      }
    }
  }

  // Compute the amount to subtract.
  let amountSatang = 0;
  let freeShipping = false;
  switch (discount.kind) {
    case "fixed_satang":
      amountSatang = Math.min(discount.valueSatang ?? 0, input.subtotalSatang);
      break;
    case "percent":
      amountSatang = Math.round(
        (input.subtotalSatang * (discount.valuePercent ?? 0)) / 100,
      );
      // Cap: a percent code can't exceed the subtotal (avoid negative
      // totals when the merchant misconfigures a 200% code).
      amountSatang = Math.min(amountSatang, input.subtotalSatang);
      break;
    case "free_shipping":
      amountSatang = input.shippingSatang;
      freeShipping = true;
      break;
  }
  if (amountSatang < 0) amountSatang = 0;

  return {
    ok: true,
    discount,
    amountSatang,
    freeShipping,
    code: redeemCode?.code ?? discount.code,
    redeemCodeId: redeemCode?.id ?? null,
  };
}

/**
 * D3: evaluate every active automatic discount against the cart and
 * return the single best one (max customer benefit), or null when none
 * applies.
 *
 * Combination rule is deliberately BEST-OF-ONE, no stacking. Shopify
 * models combinability as a 25-cell matrix (each discount declares
 * which classes it combines with, order×product×shipping); that
 * machinery exists to serve merchants running dozens of concurrent
 * promotions and is explicitly skipped here — one discount per order
 * (matching the existing one-code rule from v3.5), and when several
 * qualify the customer gets the largest. Ties break deterministically:
 * earlier createdAt wins, then id ASC — so re-running checkout never
 * flips the winner.
 *
 * Windows, redemption caps, and minimum order all reuse the same
 * validation core as typed codes.
 */
export async function evaluateAutomaticDiscounts(
  d1: D1Database,
  input: DiscountContext,
): Promise<Extract<DiscountApplyOutcome, { ok: true }> | null> {
  const db = drizzle(d1);
  // `active` is re-checked inside the shared core, but filtering here
  // keeps the common case (no automatics configured) to one cheap
  // indexed-scan query with zero follow-up cap lookups.
  const candidates = await db
    .select()
    .from(shopDiscountCodes)
    .where(
      and(
        eq(shopDiscountCodes.method, "automatic"),
        eq(shopDiscountCodes.active, true),
        eq(shopDiscountCodes.engineVersion, 1),
      ),
    )
    .all();

  let best: Extract<DiscountApplyOutcome, { ok: true }> | null = null;
  for (const candidate of candidates) {
    const outcome = await evaluateDiscountAgainstContext(db, candidate, input);
    if (!outcome.ok) continue;
    if (
      best === null ||
      outcome.amountSatang > best.amountSatang ||
      (outcome.amountSatang === best.amountSatang &&
        (outcome.discount.createdAt < best.discount.createdAt ||
          (outcome.discount.createdAt === best.discount.createdAt &&
            outcome.discount.id < best.discount.id)))
    ) {
      best = outcome;
    }
  }
  return best;
}

/**
 * D3 combination rule, factored pure so checkout/start and tests share
 * it: BEST-OF one discount — the typed code vs the best automatic,
 * whichever benefits the customer more. Tie goes to the typed code
 * (the customer expressed intent and expects THAT code on the
 * receipt). Returns null when neither applies.
 */
export function chooseBestDiscount(
  codeOutcome: DiscountApplyOutcome | null,
  autoOutcome: Extract<DiscountApplyOutcome, { ok: true }> | null,
): Extract<DiscountApplyOutcome, { ok: true }> | null {
  const code = codeOutcome?.ok ? codeOutcome : null;
  if (code && (!autoOutcome || code.amountSatang >= autoOutcome.amountSatang)) {
    return code;
  }
  return autoOutcome;
}

/** One row of the connector redemption feed (0071). */
export type RedemptionFeedUpdate = {
  discountId: string;
  orderId: string;
  redeemCodeId?: string | null;
  status: "reserved" | "redeemed" | "released";
  amountSatang: number;
  centralStatus?: string | null;
  reason?: "cancelled" | "expired" | null;
};

/**
 * Record the latest state of a use in shop_discount_redemption_feed
 * (0071), which GET /discount-redemptions reads. Best-effort: the feed
 * is a connector's safety net next to the events, so a failed write is
 * logged and never fails the checkout or payment that caused it.
 */
export async function recordRedemptionFeed(
  d1: D1Database,
  updates: RedemptionFeedUpdate[],
  now: string = new Date().toISOString(),
): Promise<void> {
  if (updates.length === 0) return;
  try {
    await d1.batch(
      updates.map((u) =>
        d1
          .prepare(
            `INSERT INTO shop_discount_redemption_feed
               (id, discount_id, order_id, redeem_code_id, status, amount_satang,
                central_status, reason, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?9)
             ON CONFLICT(discount_id, order_id) DO UPDATE SET
               status = excluded.status,
               amount_satang = CASE WHEN excluded.status = 'released'
                 THEN shop_discount_redemption_feed.amount_satang
                 ELSE excluded.amount_satang END,
               redeem_code_id = COALESCE(excluded.redeem_code_id,
                 shop_discount_redemption_feed.redeem_code_id),
               central_status = COALESCE(excluded.central_status,
                 shop_discount_redemption_feed.central_status),
               reason = excluded.reason,
               updated_at = excluded.updated_at`,
          )
          .bind(
            `rdm_${nanoid(16)}`,
            u.discountId,
            u.orderId,
            u.redeemCodeId ?? null,
            u.status,
            u.amountSatang,
            u.centralStatus ?? null,
            u.reason ?? null,
            now,
          ),
      ),
    );
  } catch (err) {
    console.warn(
      "[shop.discount] redemption feed write failed:",
      err instanceof Error ? err.message : err,
    );
  }
}

/**
 * Atomically claim one use of a discount for an order that is about to
 * be created (0038). The cap checks and the insert are ONE statement —
 * `INSERT ... SELECT ... WHERE (count) < cap` — so two checkouts racing
 * for the last use of a code cannot both succeed: SQLite (and D1)
 * execute a statement atomically, and the loser's insert selects no row
 * (`changes === 0`).
 *
 * Counting mirrors `evaluateDiscountAgainstContext`: every row (reserved
 * or redeemed) counts toward `max_redemptions`; `max_per_customer` is
 * keyed by user id when signed in, else by lowercased email, else
 * (0052) by E.164 phone.
 *
 * 0052: with `redeemCodeId` (a typed code) the same statement also
 * requires the code to be active, unexpired, bound to this identity (or
 * unbound), and under its own `max_uses`. So two checkouts racing for a
 * single-use personal code cannot both win, and a code bound to someone
 * else can't be claimed even if the cart-page check was skipped.
 *
 * Returns true when the use was claimed (or this order already holds
 * it — idempotent on the (discount_id, order_id) primary key).
 */
export async function reserveRedemption(
  d1: D1Database,
  input: {
    discountId: string;
    orderId: string;
    userId?: string | null;
    userEmail?: string | null;
    /** 0052: any common format; stored as E.164. */
    userPhone?: string | null;
    /** 0052: the typed code's redeem-code row; null for automatics. */
    redeemCodeId?: string | null;
    amountSatang: number;
  },
): Promise<boolean> {
  const userId = input.userId ?? null;
  const email = emailKey(input.userEmail);
  const phone = normalizePhone(input.userPhone);
  const result = await d1
    .prepare(
      `INSERT OR IGNORE INTO shop_discount_redemptions
         (discount_id, order_id, user_id, user_email, amount_satang, redeemed_at, status,
          redeem_code_id, customer_phone)
       SELECT d.id, ?2, ?3, ?4, ?5, ?6, 'reserved', ?7, ?8
       FROM shop_discount_codes d
       WHERE d.id = ?1
         AND (d.max_redemptions IS NULL
              OR (SELECT COUNT(*) FROM shop_discount_redemptions r
                  WHERE r.discount_id = ?1) < d.max_redemptions)
         AND (d.max_per_customer IS NULL
              OR (?3 IS NULL AND ?4 IS NULL AND ?8 IS NULL)
              OR (SELECT COUNT(*) FROM shop_discount_redemptions r
                  WHERE r.discount_id = ?1
                    AND CASE WHEN ?3 IS NOT NULL THEN r.user_id = ?3
                             WHEN ?4 IS NOT NULL THEN r.user_email = ?4
                             ELSE r.customer_phone = ?8 END) < d.max_per_customer)
         AND (?7 IS NULL OR EXISTS (
              SELECT 1 FROM shop_discount_redeem_codes rc
              WHERE rc.id = ?7
                AND rc.discount_id = d.id
                AND rc.status = 'active'
                AND (rc.expires_at IS NULL OR rc.expires_at > ?6)
                AND ((rc.customer_id IS NULL AND rc.customer_email IS NULL
                      AND rc.customer_phone IS NULL)
                     OR (?3 IS NOT NULL AND rc.customer_id = ?3)
                     OR (?4 IS NOT NULL AND rc.customer_email = ?4)
                     OR (?8 IS NOT NULL AND rc.customer_phone = ?8))
                AND (rc.max_uses IS NULL
                     OR (SELECT COUNT(*) FROM shop_discount_redemptions r2
                         WHERE r2.redeem_code_id = ?7) < rc.max_uses)))`,
    )
    .bind(
      input.discountId,
      input.orderId,
      userId,
      email,
      input.amountSatang,
      new Date().toISOString(),
      input.redeemCodeId ?? null,
      phone,
    )
    .run();
  if (((result.meta as { changes?: number })?.changes ?? 0) > 0) {
    await recordRedemptionFeed(d1, [
      {
        discountId: input.discountId,
        orderId: input.orderId,
        redeemCodeId: input.redeemCodeId ?? null,
        status: "reserved",
        amountSatang: input.amountSatang,
      },
    ]);
    return true;
  }
  // 0 changes: either the cap is reached, or this order already holds
  // the use (a replay). Only the latter is a success.
  const existing = await d1
    .prepare(
      `SELECT 1 AS held FROM shop_discount_redemptions
       WHERE discount_id = ?1 AND order_id = ?2`,
    )
    .bind(input.discountId, input.orderId)
    .first<{ held: number }>();
  return Boolean(existing);
}

/**
 * Give back a RESERVED use when its order is cancelled or expires.
 * Redeemed (paid) uses are never released here — a refund does not
 * hand a single-use code back. Idempotent.
 */
export async function releaseRedemption(
  d1: D1Database,
  orderId: string,
  reason: "cancelled" | "expired" = "cancelled",
): Promise<ReleasedRedemption[]> {
  const held = await d1
    .prepare(
      `SELECT r.discount_id, r.redeem_code_id, r.amount_satang, r.central_status,
              r.central_reservation_id, r.central_connector_id,
              COALESCE(rc.code, d.code) AS code
       FROM shop_discount_redemptions r
       LEFT JOIN shop_discount_redeem_codes rc ON rc.id = r.redeem_code_id
       LEFT JOIN shop_discount_codes d ON d.id = r.discount_id
       WHERE r.order_id = ?1 AND r.status = 'reserved'`,
    )
    .bind(orderId)
    .all<{
      discount_id: string;
      redeem_code_id: string | null;
      amount_satang: number;
      central_status: string | null;
      central_reservation_id: string | null;
      central_connector_id: string | null;
      code: string | null;
    }>();
  const rows = held.results ?? [];
  if (rows.length === 0) return [];
  await d1
    .prepare(
      `DELETE FROM shop_discount_redemptions
       WHERE order_id = ?1 AND status = 'reserved'`,
    )
    .bind(orderId)
    .run();
  // §7: a code held centrally (Tonbab) is released there too, by a
  // retried sync job. If this queueing is lost, Tonbab's reservation
  // lapses on its own TTL.
  for (const r of rows) {
    if (
      r.central_status === "reserved" &&
      r.central_reservation_id &&
      r.central_connector_id &&
      r.code
    ) {
      await queueCentralFollowUp(d1, {
        connectorId: r.central_connector_id,
        action: "release",
        discountId: r.discount_id,
        orderId,
        code: r.code,
        reservationId: r.central_reservation_id,
        amountSatang: r.amount_satang,
        reason,
      }).catch(() => {
        /* best-effort: the central TTL covers a lost release */
      });
    }
  }
  await recordRedemptionFeed(
    d1,
    rows.map((r) => ({
      discountId: r.discount_id,
      orderId,
      redeemCodeId: r.redeem_code_id,
      status: "released" as const,
      amountSatang: r.amount_satang,
      reason,
    })),
  );
  return rows.map((r) => ({
    discountId: r.discount_id,
    redeemCodeId: r.redeem_code_id,
    amountSatang: r.amount_satang,
    centralStatus: r.central_status,
    centralReservationId: r.central_reservation_id,
  }));
}

/** A reserved use given back by `releaseRedemption`. */
export type ReleasedRedemption = {
  discountId: string;
  redeemCodeId: string | null;
  amountSatang: number;
  centralStatus: string | null;
  centralReservationId: string | null;
};

/**
 * Finalise an order's redemption at payment: a reserved row flips to
 * 'redeemed'; when there is no row at all (the reservation was released
 * because the order expired, then the money arrived anyway) one is
 * inserted — the customer paid the discounted total, so the use counts
 * even if that takes the code past its cap. Idempotent.
 *
 * 0052: pass `code` (the order's code snapshot) so a re-inserted row
 * still records which redeem code was used.
 */
export async function finalizeRedemption(
  d1: D1Database,
  input: {
    discountId: string;
    orderId: string;
    userId?: string | null;
    userEmail?: string | null;
    userPhone?: string | null;
    code?: string | null;
    amountSatang: number;
  },
): Promise<void> {
  const now = new Date().toISOString();
  const flipped = await d1
    .prepare(
      `UPDATE shop_discount_redemptions
       SET status = 'redeemed', redeemed_at = ?3
       WHERE discount_id = ?1 AND order_id = ?2 AND status = 'reserved'`,
    )
    .bind(input.discountId, input.orderId, now)
    .run();
  if (((flipped.meta as { changes?: number })?.changes ?? 0) > 0) {
    await recordRedemptionFeed(
      d1,
      [
        {
          discountId: input.discountId,
          orderId: input.orderId,
          status: "redeemed",
          amountSatang: input.amountSatang,
        },
      ],
      now,
    );
    return;
  }
  let redeemCodeId: string | null = null;
  const code = input.code?.trim().toUpperCase();
  if (code) {
    const rc = await d1
      .prepare(
        `SELECT id FROM shop_discount_redeem_codes
         WHERE code = ?1 AND discount_id = ?2`,
      )
      .bind(code, input.discountId)
      .first<{ id: string }>();
    redeemCodeId = rc?.id ?? null;
  }
  await recordRedemption(d1, { ...input, redeemCodeId });
  await recordRedemptionFeed(
    d1,
    [
      {
        discountId: input.discountId,
        orderId: input.orderId,
        redeemCodeId,
        status: "redeemed",
        amountSatang: input.amountSatang,
      },
    ],
    now,
  );
}

/**
 * Record a redeemed use directly. Idempotent — composite PK on
 * (discountId, orderId) means a webhook retry inserts nothing new.
 * Callers do NOT need to wrap this in a try/catch for double-fire;
 * the `INSERT OR IGNORE` semantics handle it.
 */
export async function recordRedemption(
  d1: D1Database,
  input: {
    discountId: string;
    orderId: string;
    userId?: string | null;
    userEmail?: string | null;
    userPhone?: string | null;
    redeemCodeId?: string | null;
    amountSatang: number;
  },
): Promise<void> {
  // D1 doesn't expose `.onConflictDoNothing()` uniformly across drizzle
  // versions on the sqlite dialect. Use raw SQL for the ignore-on-
  // conflict semantic — simplest correct path.
  await d1
    .prepare(
      `INSERT OR IGNORE INTO shop_discount_redemptions
         (discount_id, order_id, user_id, user_email, amount_satang, redeemed_at, status,
          redeem_code_id, customer_phone)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, 'redeemed', ?7, ?8)`,
    )
    .bind(
      input.discountId,
      input.orderId,
      input.userId ?? null,
      input.userEmail?.toLowerCase() ?? null,
      input.amountSatang,
      new Date().toISOString(),
      input.redeemCodeId ?? null,
      normalizePhone(input.userPhone),
    )
    .run();
}

/** Admin CRUD helpers. */
export async function listDiscounts(
  d1: D1Database,
): Promise<ShopDiscountCode[]> {
  const db = drizzle(d1);
  return db
    .select()
    .from(shopDiscountCodes)
    .orderBy(shopDiscountCodes.createdAt)
    .all();
}

export type CreateDiscountInput = {
  /**
   * Required for method='code' (unless `codeSet: 'unique'`). Ignored for
   * method='automatic' — automatic rows get an auto-generated
   * `AUTO-<nanoid>` sentinel (the column is NOT NULL + UNIQUE; see
   * 0028's rationale).
   */
  code?: string;
  /** D3: defaults to 'code' (the pre-0028 behavior). */
  method?: "code" | "automatic";
  /**
   * 0052: 'unique' creates a code promotion with no code of its own (a
   * `SET-<nanoid>` sentinel); personal codes are added afterwards with
   * `addRedeemCodes`. Omitted: the single `code` above.
   */
  codeSet?: "unique";
  kind: "fixed_satang" | "percent" | "free_shipping";
  valueSatang?: number;
  valuePercent?: number;
  maxRedemptions?: number | null;
  maxPerCustomer?: number | null;
  minOrderSatang?: number | null;
  startsAt?: string | null;
  endsAt?: string | null;
  description?: string | null;
  createdBy?: string;
};

/** Typed-code charset for codes created in the admin (pre-0052 rule). */
const LOCAL_CODE_RE = /^[A-Z0-9_-]{2,32}$/;
/** Connector code rule (promotions.md §2); same as PROMOTION_CODE_RE. */
const CONTRACT_CODE_RE = /^(?=.{4,32}$)[A-Z0-9]+(?:-[A-Z0-9]+)*$/;
/** Prefixes reserved for sentinel codes on promotion rows. */
const SENTINEL_RE = /^(AUTO|SET)-/;

export async function createDiscount(
  d1: D1Database,
  input: CreateDiscountInput,
): Promise<string> {
  const method = input.method ?? "code";
  const unique = method === "code" && input.codeSet === "unique";
  let canonicalCode: string;
  if (method === "automatic") {
    // Sentinel — satisfies NOT NULL + UNIQUE, never typed by anyone.
    // nanoid's alphabet is [A-Za-z0-9_-], so the uppercased sentinel
    // stays inside the code charset. Collision odds at 10 chars are
    // negligible for admin-created rows; the UNIQUE index backstops.
    canonicalCode = `AUTO-${nanoid(10).toUpperCase()}`;
  } else if (unique) {
    // 0052: same idea for a promotion whose codes are all personal.
    canonicalCode = `SET-${nanoid(10).toUpperCase()}`;
  } else {
    canonicalCode = (input.code ?? "").trim().toUpperCase();
    if (!LOCAL_CODE_RE.test(canonicalCode)) {
      throw new Error(
        `Discount code must be 2-32 chars, A-Z / 0-9 / _ / - only (got: ${input.code})`,
      );
    }
    if (SENTINEL_RE.test(canonicalCode)) {
      throw new Error(
        `Discount codes can't start with AUTO- or SET- (got: ${input.code})`,
      );
    }
  }
  const db = drizzle(d1);
  const id = nanoid();
  const now = new Date().toISOString();
  // 0052: for a typed code, the AFTER INSERT trigger
  // (shop_discount_codes_redeem_code_ai) writes the matching row in
  // shop_discount_redeem_codes in the same statement, so the code is
  // findable at checkout and a code that already exists as another
  // promotion's personal code fails the whole insert.
  await db.insert(shopDiscountCodes).values({
    id,
    code: canonicalCode,
    method,
    kind: input.kind,
    valueSatang: input.valueSatang ?? null,
    valuePercent: input.valuePercent ?? null,
    maxRedemptions: input.maxRedemptions ?? null,
    maxPerCustomer: input.maxPerCustomer ?? null,
    minOrderSatang: input.minOrderSatang ?? null,
    startsAt: input.startsAt ?? null,
    endsAt: input.endsAt ?? null,
    active: true,
    description: input.description ?? null,
    createdBy: input.createdBy ?? null,
    createdAt: now,
    updatedAt: now,
    codeSetKind: unique ? "unique" : null,
  });
  return id;
}

export type RedeemCodeInput = {
  code: string;
  /** null/undefined = unlimited; 1 = single use. */
  maxUses?: number | null;
  /** ISO timestamp; the code is valid while now < expiresAt. */
  expiresAt?: string | null;
  customerId?: string | null;
  /** Stored lower-case. */
  customerEmail?: string | null;
  /** Any common format; stored as E.164. */
  customerPhone?: string | null;
  batchId?: string | null;
  externalRef?: string | null;
};

export type RedeemCodeResult = {
  code: string;
  result: "created" | "exists" | "code_taken" | "invalid";
  id?: string;
  error?: string;
};

/** Upper bound per call: one D1 batch, well inside bound-parameter limits. */
export const MAX_REDEEM_CODES_PER_CALL = 500;

/**
 * 0052: add codes to a promotion — personal codes with their own usage
 * limit, expiry and binding, or extra shared codes. One result per item,
 * in order; one bad item never fails the rest:
 *   - created: new row;
 *   - exists: this promotion already has the code (same external_ref
 *     when one is given), so a retry is safe;
 *   - code_taken: the text belongs to another promotion or another
 *     external_ref (also a duplicate inside the same call);
 *   - invalid: bad code text, binding format, limit or expiry.
 */
export async function addRedeemCodes(
  d1: D1Database,
  discountId: string,
  items: RedeemCodeInput[],
  opts: {
    /**
     * `contract` (codes pushed by a connector): upper-case A–Z, 0–9 and
     * single hyphens, 4–32 characters (promotions.md §2). Default
     * `local`: the admin's 2–32 characters with `_` allowed.
     */
    codeRule?: "local" | "contract";
  } = {},
): Promise<RedeemCodeResult[]> {
  const codeRe =
    opts.codeRule === "contract" ? CONTRACT_CODE_RE : LOCAL_CODE_RE;
  if (items.length > MAX_REDEEM_CODES_PER_CALL) {
    throw new Error(
      `At most ${MAX_REDEEM_CODES_PER_CALL} codes per call (got ${items.length})`,
    );
  }
  const discount = await d1
    .prepare(`SELECT id, method FROM shop_discount_codes WHERE id = ?1`)
    .bind(discountId)
    .first<{ id: string; method: string }>();
  if (!discount) throw new Error(`Discount ${discountId} not found`);
  if (discount.method !== "code") {
    throw new Error("Automatic discounts have no codes");
  }

  const now = new Date().toISOString();
  const results: RedeemCodeResult[] = [];
  const pending: Array<{ index: number; id: string; row: unknown[] }> = [];
  const seen = new Set<string>();
  for (const item of items) {
    const code = (item.code ?? "").trim().toUpperCase();
    const invalid = (error: string) =>
      results.push({ code, result: "invalid", error });
    if (!codeRe.test(code) || SENTINEL_RE.test(code)) {
      invalid(
        opts.codeRule === "contract"
          ? "code must be 4-32 chars of A-Z / 0-9 with single hyphens"
          : "code must be 2-32 chars of A-Z / 0-9 / _ / -",
      );
      continue;
    }
    if (
      item.maxUses != null &&
      (!Number.isSafeInteger(item.maxUses) || item.maxUses < 1)
    ) {
      invalid("maxUses must be a positive integer");
      continue;
    }
    if (item.expiresAt != null && Number.isNaN(Date.parse(item.expiresAt))) {
      invalid("expiresAt must be an ISO timestamp");
      continue;
    }
    const email = emailKey(item.customerEmail);
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      invalid("customerEmail is not an email address");
      continue;
    }
    let phone: string | null = null;
    if (item.customerPhone) {
      phone = normalizePhone(item.customerPhone);
      if (!phone) {
        invalid("customerPhone is not a phone number");
        continue;
      }
    }
    if (seen.has(code)) {
      results.push({ code, result: "code_taken", error: "duplicate in batch" });
      continue;
    }
    seen.add(code);
    const id = `rc_${nanoid()}`;
    results.push({ code, result: "created", id });
    pending.push({
      index: results.length - 1,
      id,
      row: [
        id,
        discountId,
        code,
        item.maxUses ?? null,
        item.customerId ?? null,
        email,
        phone,
        item.expiresAt ? new Date(item.expiresAt).toISOString() : null,
        item.batchId ?? null,
        item.externalRef ?? null,
        now,
      ],
    });
  }
  if (pending.length === 0) return results;

  // INSERT OR IGNORE: a code that already exists anywhere is skipped
  // without failing the batch; the follow-up read says which ones.
  await d1.batch(
    pending.map((p) =>
      d1
        .prepare(
          `INSERT OR IGNORE INTO shop_discount_redeem_codes
             (id, discount_id, code, max_uses, customer_id, customer_email,
              customer_phone, expires_at, status, batch_id, external_ref,
              issued_at, created_at, updated_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'active', ?9, ?10, ?11, ?11, ?11)`,
        )
        .bind(...p.row),
    ),
  );
  for (const p of pending) {
    const code = results[p.index].code;
    const externalRef = p.row[9] as string | null;
    const row = await d1
      .prepare(
        `SELECT id, discount_id, external_ref FROM shop_discount_redeem_codes
         WHERE code = ?1`,
      )
      .bind(code)
      .first<{
        id: string;
        discount_id: string;
        external_ref: string | null;
      }>();
    if (row?.id === p.id) continue;
    if (
      row &&
      row.discount_id === discountId &&
      (externalRef === null || row.external_ref === externalRef)
    ) {
      results[p.index] = { code, result: "exists", id: row.id };
    } else {
      results[p.index] = {
        code,
        result: "code_taken",
        error: "the code is already in use",
      };
    }
  }
  return results;
}

/** A use as the discount.* events describe it (contract §4). */
export type DiscountUseEventPayload = {
  discount_id: string;
  external_id: string | null;
  code: string | null;
  code_external_ref: string | null;
  order_id: string;
  order_number: string;
  channel: string;
  central_status: string | null;
  updated_at: string;
  amount_satang?: number;
  reason?: "cancelled" | "expired";
};

/**
 * The uses on an order that a connector must hear about: a use of a
 * code with its own usage limit (`max_uses`) from a connector-managed
 * promotion (`source = 'connector:…'`). Those are the codes a connector
 * burns on its other channels (contracts/connectors/promotions.md §4).
 *
 * `uses` defaults to the order's live uses; pass the rows
 * `releaseRedemption` returned for a release (they are gone by then).
 */
export async function connectorDiscountUses(
  d1: D1Database,
  orderId: string,
  uses?: Array<{
    discountId: string;
    redeemCodeId: string | null;
    amountSatang: number;
    centralStatus?: string | null;
  }>,
): Promise<DiscountUseEventPayload[]> {
  const live =
    uses ??
    (
      (
        await d1
          .prepare(
            `SELECT discount_id, redeem_code_id, amount_satang, central_status
             FROM shop_discount_redemptions WHERE order_id = ?1`,
          )
          .bind(orderId)
          .all<{
            discount_id: string;
            redeem_code_id: string | null;
            amount_satang: number;
            central_status: string | null;
          }>()
      ).results ?? []
    ).map((r) => ({
      discountId: r.discount_id,
      redeemCodeId: r.redeem_code_id,
      amountSatang: r.amount_satang,
      centralStatus: r.central_status,
    }));
  const withCode = live.filter((u) => u.redeemCodeId);
  if (withCode.length === 0) return [];
  const order = await d1
    .prepare(
      `SELECT order_number, channel, updated_at FROM shop_orders WHERE id = ?1`,
    )
    .bind(orderId)
    .first<{ order_number: string; channel: string; updated_at: string }>();
  if (!order) return [];
  const out: DiscountUseEventPayload[] = [];
  for (const u of withCode) {
    const row = await d1
      .prepare(
        `SELECT d.external_id, rc.code, rc.external_ref
         FROM shop_discount_codes d
         JOIN shop_discount_redeem_codes rc ON rc.discount_id = d.id
         WHERE d.id = ?1 AND rc.id = ?2
           AND d.source LIKE 'connector:%' AND rc.max_uses IS NOT NULL`,
      )
      .bind(u.discountId, u.redeemCodeId)
      .first<{
        external_id: string | null;
        code: string;
        external_ref: string | null;
      }>();
    if (!row) continue;
    out.push({
      discount_id: u.discountId,
      external_id: row.external_id,
      code: row.code,
      code_external_ref: row.external_ref,
      order_id: orderId,
      order_number: order.order_number,
      channel: order.channel,
      central_status: u.centralStatus ?? null,
      updated_at: new Date().toISOString(),
      amount_satang: u.amountSatang,
    });
  }
  return out;
}
