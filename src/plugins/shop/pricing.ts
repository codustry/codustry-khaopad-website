/**
 * Cart pricing with the promotions engine: the ONE place that decides
 * the money of a cart. The cart page, the checkout page (and its Pay
 * button), checkout/start and the order record all call `priceCart`, so
 * they show and charge the same discount, shipping, tax and total.
 *
 *   load lines + candidates → evaluate → reconcile gift lines →
 *   evaluate again → computeTotals(lineDiscounts, shippingDiscount)
 *
 * Gift lines are only written while the cart is `open` and the caller
 * allows it (`reconcileGifts`); a locked cart is priced as it is.
 *
 * Cart codes: up to MAX_CART_CODES typed codes, kept in
 * `shop_carts.discount_code` separated by a space (a code never contains
 * one). A value starting `attribution:` is the federation stash, not a
 * code.
 */
import { nanoid } from "nanoid";
import { normalizePhone } from "$lib/shop/phone";
import {
  evaluatePromotions,
  lineDiscountsOf,
  loadCandidates,
  loadLineFacts,
  paidOrderCount,
  MAX_CART_CODES,
  type AppliedDiscount,
  type Candidate,
  type DiscountRejectReason,
  type EngineLine,
  type EngineResult,
} from "./promotions";
import { computeTotals, type OrderTotals, type TaxConfig } from "./totals";

// ── Cart codes ──────────────────────────────────────────────

/** The typed codes stored on a cart, upper-cased, in the order added. */
export function cartCodes(stored: string | null | undefined): string[] {
  if (!stored || stored.startsWith("attribution:")) return [];
  return [
    ...new Set(
      stored
        .split(/\s+/)
        .map((c) => c.trim().toUpperCase())
        .filter(Boolean),
    ),
  ];
}

/** Stored value with `code` added (last) — null when already full. */
export function withCartCode(
  stored: string | null | undefined,
  code: string,
): string | null {
  const codes = cartCodes(stored);
  const c = code.trim().toUpperCase();
  if (codes.includes(c)) return codes.join(" ");
  if (codes.length >= MAX_CART_CODES) return null;
  return [...codes, c].join(" ");
}

/** Stored value without `code`; null when none is left. */
export function withoutCartCode(
  stored: string | null | undefined,
  code: string,
): string | null {
  const c = code.trim().toUpperCase();
  const left = cartCodes(stored).filter((x) => x !== c);
  return left.length ? left.join(" ") : null;
}

// ── Pricing ─────────────────────────────────────────────────

export type PricingCustomer = {
  userId?: string | null;
  email?: string | null;
  /** Any common Thai format; normalised to E.164 here. */
  phone?: string | null;
};

export type PriceCartInput = {
  cartId: string;
  /** Defaults to the cart's stored codes. */
  codes?: string[];
  customer: PricingCustomer;
  /** The shipping quote (without a COD fee); null = not chosen yet. */
  shipping: { satang: number; country: string; postcode?: string } | null;
  /** Added to the shipping line; never discounted. */
  codFeeSatang?: number;
  tax: TaxConfig;
  /** Write gift lines to an open cart (default true). */
  reconcileGifts?: boolean;
  now?: string;
};

export type PricedLine = {
  id: string;
  variantId: string;
  quantity: number;
  unitPriceSatang: number;
  isGift: boolean;
  giftDiscountId: string | null;
  /** Σ of every discount's allocation to this line. */
  discountSatang: number;
};

export type CodeStatus =
  | {
      code: string;
      ok: true;
      discountId: string;
      /** Money off from this code (goods + shipping). */
      amountSatang: number;
      freeShipping: boolean;
      /** The code adds a gift line. */
      gift: boolean;
    }
  | {
      code: string;
      ok: false;
      reason: DiscountRejectReason | "MAX_CODES";
    };

/** An applied discount with what the order record needs. */
export type PricedDiscount = AppliedDiscount & {
  title: string | null;
  titles: { th?: string; en?: string } | null;
  valueJson: string | null;
  redemptionScope: "local" | "global";
};

export type PricedCart = {
  lines: PricedLine[];
  result: EngineResult;
  discounts: PricedDiscount[];
  /** One entry per typed code, in the order the cart holds them. */
  codes: CodeStatus[];
  /** Automatic discounts that apply. */
  automatic: PricedDiscount[];
  totals: OrderTotals;
  /** Goods minus goods discounts (before shipping and tax). */
  goodsAfterDiscountSatang: number;
};

type CartRow = {
  id: string;
  status: string;
  discount_code: string | null;
  declined_gifts_json: string | null;
};
type ItemRow = {
  id: string;
  variant_id: string;
  quantity: number;
  price_satang_at_add: number;
  is_gift: number;
  gift_discount_id: string | null;
};

function declined(json: string | null): string[] {
  if (!json) return [];
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? v.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function readCart(
  d1: D1Database,
  cartId: string,
): Promise<{ cart: CartRow | null; items: ItemRow[] }> {
  const cart = await d1
    .prepare(
      `SELECT id, status, discount_code, declined_gifts_json FROM shop_carts WHERE id = ?1`,
    )
    .bind(cartId)
    .first<CartRow>();
  if (!cart) return { cart: null, items: [] };
  const items =
    (
      await d1
        .prepare(
          `SELECT id, variant_id, quantity, price_satang_at_add, is_gift, gift_discount_id
           FROM shop_cart_items WHERE cart_id = ?1 ORDER BY added_at, id`,
        )
        .bind(cartId)
        .all<ItemRow>()
    ).results ?? [];
  return { cart, items };
}

/**
 * Add the gift lines the engine asks for, drop the ones whose promotion
 * no longer applies. Returns true when the cart changed.
 */
async function reconcile(
  d1: D1Database,
  cartId: string,
  result: EngineResult,
  now: string,
): Promise<boolean> {
  const stmts: D1PreparedStatement[] = [];
  for (const id of result.giftsToRemove) {
    stmts.push(
      d1
        .prepare(
          `DELETE FROM shop_cart_items WHERE id = ?1 AND cart_id = ?2 AND is_gift = 1`,
        )
        .bind(id, cartId),
    );
  }
  for (const g of result.giftsToAdd) {
    stmts.push(
      d1
        .prepare(
          `INSERT INTO shop_cart_items
             (id, cart_id, variant_id, quantity, price_satang_at_add, added_at, is_gift, gift_discount_id)
           SELECT ?1, ?2, ?3, ?4, ?5, ?6, 1, ?7
           WHERE NOT EXISTS (
             SELECT 1 FROM shop_cart_items WHERE cart_id = ?2 AND is_gift = 1 AND gift_discount_id = ?7
           )`,
        )
        .bind(
          nanoid(),
          cartId,
          g.variantId,
          g.quantity,
          g.unitPriceSatang,
          now,
          g.discountId,
        ),
    );
  }
  if (!stmts.length) return false;
  await d1.batch(stmts);
  return true;
}

function engineLines(
  items: ItemRow[],
  facts: Awaited<ReturnType<typeof loadLineFacts>>,
): EngineLine[] {
  return items.map((i) => {
    const f = facts.get(i.variant_id);
    return {
      id: i.id,
      variantId: i.variant_id,
      productId: f?.productId ?? "",
      sku: f?.sku ?? null,
      collectionIds: f?.collectionIds ?? [],
      unitPriceSatang: i.price_satang_at_add,
      quantity: i.quantity,
      onSale: f?.onSale ?? false,
      isGift: Boolean(i.is_gift),
      ...(i.gift_discount_id ? { giftDiscountId: i.gift_discount_id } : {}),
    };
  });
}

export async function priceCart(
  d1: D1Database,
  input: PriceCartInput,
): Promise<PricedCart> {
  const now = input.now ?? new Date().toISOString();
  const customer = {
    userId: input.customer.userId ?? null,
    email: input.customer.email
      ? input.customer.email.trim().toLowerCase()
      : null,
    phone: normalizePhone(input.customer.phone) ?? null,
    paidOrderCount: null as number | null,
  };

  let { cart, items } = await readCart(d1, input.cartId);
  if (!cart) throw new Error(`Cart ${input.cartId} not found`);
  const codes = input.codes ?? cartCodes(cart.discount_code);
  const loaded = await loadCandidates(d1, { codes, customer });
  if (
    loaded.candidates.some(
      (c) => c.promotion.eligibility?.segment === "first_order",
    )
  ) {
    customer.paidOrderCount = await paidOrderCount(d1, customer);
  }

  const evaluate = async () => {
    const facts = await loadLineFacts(
      d1,
      items.map((i) => i.variant_id),
    );
    const lines = engineLines(items, facts);
    const result = evaluatePromotions({
      lines,
      shipping: input.shipping,
      customer,
      candidates: loaded.candidates,
      now,
      declinedGifts: declined(cart!.declined_gifts_json),
    });
    return { lines, result };
  };

  let { lines, result } = await evaluate();
  const mayWrite = (input.reconcileGifts ?? true) && cart.status === "open";
  for (let pass = 0; mayWrite && pass < 2; pass++) {
    if (!(await reconcile(d1, cart.id, result, now))) break;
    ({ cart, items } = await readCart(d1, input.cartId));
    if (!cart) throw new Error(`Cart ${input.cartId} not found`);
    ({ lines, result } = await evaluate());
  }

  // Without writing, a gift line that isn't in the cart yet can't be
  // priced: keep the money consistent with the lines that exist. On an
  // open cart (a read-only preview: the discount endpoint, the summary)
  // the code is still good and its gift arrives with the next cart load;
  // a locked cart can't take the line, so the promotion doesn't apply.
  const pendingGiftCodes = new Map<string, string>();
  const droppedCodes = new Set<string>();
  if (!mayWrite && (result.giftsToAdd.length || result.giftsToRemove.length)) {
    const pendingGift = new Set(result.giftsToAdd.map((g) => g.discountId));
    for (const a of result.applied) {
      if (!pendingGift.has(a.discountId) || a.method !== "code") continue;
      if (cart.status === "open") pendingGiftCodes.set(a.code, a.discountId);
      else droppedCodes.add(a.code);
    }
    const applied = result.applied.filter(
      (a) => !pendingGift.has(a.discountId),
    );
    result = {
      ...result,
      applied,
      giftsToAdd: [],
      discountSatang: applied.reduce((s, a) => s + a.amountSatang, 0),
      shippingDiscountSatang: applied.reduce((s, a) => s + a.shippingSatang, 0),
    };
  }

  const byId = new Map<string, Candidate>(
    loaded.candidates.map((c) => [c.promotion.id, c]),
  );
  const discounts: PricedDiscount[] = result.applied.map((a) => {
    const p = byId.get(a.discountId)?.promotion;
    return {
      ...a,
      title: p?.title ?? null,
      titles: p?.titles ?? null,
      valueJson: p?.value ? JSON.stringify(p.value) : null,
      redemptionScope: p?.redemptionScope ?? "local",
    };
  });

  const lineIds = lines.map((l) => l.id);
  const perLine = lineDiscountsOf(result, lineIds);
  const shippingSatang =
    (input.shipping?.satang ?? 0) + (input.codFeeSatang ?? 0);
  const totals = computeTotals({
    lines: lines.map((l) => ({
      id: l.id,
      amountSatang: l.unitPriceSatang * l.quantity,
    })),
    shippingSatang,
    discountSatang: result.discountSatang,
    lineDiscounts: perLine,
    shippingDiscountSatang: result.shippingDiscountSatang,
    tax: input.tax,
  });

  const codeStatus: CodeStatus[] = codes.map((raw) => {
    const code = raw.trim().toUpperCase();
    const problem = loaded.problems.find((p) => p.code === code);
    if (problem) return { code, ok: false, reason: problem.reason };
    const pendingId = pendingGiftCodes.get(code);
    if (pendingId) {
      return {
        code,
        ok: true,
        discountId: pendingId,
        amountSatang: 0,
        freeShipping: false,
        gift: true,
      };
    }
    const d = discounts.find((x) => x.code === code && x.method === "code");
    if (d) {
      return {
        code,
        ok: true,
        discountId: d.discountId,
        amountSatang: d.amountSatang,
        freeShipping: d.class === "shipping",
        gift: d.type === "gift_with_purchase" || d.type === "free_gift",
      };
    }
    const r = result.rejected.find((x) => x.code === code);
    if (!r && droppedCodes.has(code)) {
      // Loaded and not rejected, yet not applied: its gift couldn't be
      // added to a locked cart.
      return { code, ok: false, reason: "CONDITIONS_NOT_MET" };
    }
    return { code, ok: false, reason: r?.reason ?? "NOT_FOUND" };
  });

  const goodsDiscount = perLine.reduce(
    (s, l) => s + l.discountAllocatedSatang,
    0,
  );
  return {
    lines: lines.map((l, i) => ({
      id: l.id,
      variantId: l.variantId,
      quantity: l.quantity,
      unitPriceSatang: l.unitPriceSatang,
      isGift: l.isGift,
      giftDiscountId: l.giftDiscountId ?? null,
      discountSatang: perLine[i].discountAllocatedSatang,
    })),
    result,
    discounts,
    codes: codeStatus,
    automatic: discounts.filter((d) => d.method === "automatic"),
    totals,
    goodsAfterDiscountSatang: totals.subtotalSatang - goodsDiscount,
  };
}

/** The order record's discount input, from a priced cart. */
export function orderDiscountsFrom(priced: PricedCart) {
  return priced.discounts.map((d) => ({
    discountId: d.discountId,
    redeemCodeId: d.redeemCodeId ?? null,
    code: d.code,
    title: d.title,
    type: d.type,
    discountClass: d.class,
    method: d.method,
    valueJson: d.valueJson,
    amountSatang: d.amountSatang,
    shippingSatang: d.shippingSatang,
    redemptionScope: d.redemptionScope,
    allocations: d.lineAllocations
      .filter((a) => a.satang > 0)
      .map((a) => ({ cartItemId: a.lineId, satang: a.satang })),
  }));
}

export type OrderDiscountInput = ReturnType<typeof orderDiscountsFrom>[number];
