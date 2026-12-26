/**
 * One price for a cart, wherever it is shown or charged.
 *
 * The cart page, the checkout page, the checkout summary endpoint (the
 * Pay button) and checkout/start all call `quoteCart`, so the money they
 * show is the money the order records: the same shipping quote, the same
 * promotions engine run (`priceCart`), the same COD fee and the same tax
 * rate. Nothing here trusts the client with an amount; it sends a country,
 * a shipping method id and a payment method, and the server prices them.
 */
import { CartService } from "$plugins/shop/cart-service";
import { priceCart, type PricedCart } from "$plugins/shop/pricing";
import { quoteShipping, type ShippingQuote } from "$plugins/shop/shipping";
import { resolveTaxRate } from "$plugins/shop/tax";
import { readCodSettings } from "$plugins/shop/cod.server";
import type { CartSummary } from "$lib/shop/discount";

export type QuoteAddress = {
  countryCode: string;
  region?: string | null;
  postalCode?: string | null;
  phone?: string | null;
};

export type QuoteInput = {
  cartId: string;
  user: { id: string; email: string } | null | undefined;
  /** The checkout email, once typed (personal codes bound to an email). */
  email?: string | null;
  address?: QuoteAddress | null;
  /** Shipping method id the shopper picked; ignored without an address. */
  shippingMethod?: string | null;
  /** Cash on delivery: adds the fee after discounts. */
  cod?: boolean;
  /** Write gift lines (add/remove). False for read-only views. */
  reconcileGifts?: boolean;
  /** Price these codes instead of the cart's own (link preview). */
  codes?: string[];
};

export type CartQuote = {
  priced: PricedCart;
  summary: CartSummary;
  shipping: {
    satang: number;
    zoneId: string | null;
    /** null: no method asked for; false: the method isn't offered. */
    methodValid: boolean | null;
    quotes: ShippingQuote[];
    needsShipping: boolean;
  };
  codFeeSatang: number;
  tax: Awaited<ReturnType<typeof resolveTaxRate>>;
};

export async function quoteCart(
  d1: D1Database,
  input: QuoteInput,
): Promise<CartQuote> {
  const cartSvc = new CartService(d1);
  const ctx = await cartSvc.getCartShippingContext(input.cartId);
  const country = input.address?.countryCode?.trim().toUpperCase() ?? "";

  let quotes: ShippingQuote[] = [];
  let shippingSatang = 0;
  let zoneId: string | null = null;
  let methodValid: boolean | null = null;
  let shippingChosen = false;
  // No address but a method: quoted against the fallback ("*") zone,
  // exactly as checkout/start validates it.
  if ((input.address && country) || input.shippingMethod) {
    quotes = await quoteShipping(d1, {
      countryCode: country,
      totalWeightGrams: ctx.totalWeightGrams,
      subtotalSatang: ctx.subtotalSatang,
    });
    if (input.shippingMethod) {
      const chosen = quotes.find((q) => q.methodId === input.shippingMethod);
      methodValid = !!chosen;
      if (chosen) {
        shippingSatang = chosen.amountSatang;
        zoneId = chosen.zoneId;
        shippingChosen = true;
      }
    } else if (quotes.length === 0) {
      // Shipping not configured: the store sells at 0 (checkout/start too).
      shippingChosen = true;
    }
  }

  let codFeeSatang = 0;
  if (input.cod) {
    const cod = await readCodSettings(d1);
    codFeeSatang = cod.enabled ? cod.feeSatang : 0;
  }

  const tax = await resolveTaxRate(d1, {
    countryCode: country,
    regionCode: input.address?.region ?? undefined,
  });

  const priced = await priceCart(d1, {
    cartId: input.cartId,
    codes: input.codes,
    customer: {
      userId: input.user?.id ?? null,
      email: input.email ?? input.user?.email ?? null,
      phone: input.address?.phone ?? null,
    },
    shipping:
      shippingChosen || (input.address && country)
        ? {
            satang: shippingSatang,
            country,
            ...(input.address?.postalCode
              ? { postcode: input.address.postalCode }
              : {}),
          }
        : null,
    codFeeSatang,
    tax,
    reconcileGifts: input.reconcileGifts ?? false,
  });

  return {
    priced,
    summary: summarize(priced, {
      shippingChosen,
      shippingSatang,
      codFeeSatang,
    }),
    shipping: {
      satang: shippingSatang,
      zoneId,
      methodValid,
      quotes,
      needsShipping: ctx.needsShipping,
    },
    codFeeSatang,
    tax,
  };
}

/** The client-safe view of a priced cart. */
export function summarize(
  priced: PricedCart,
  opts: {
    shippingChosen: boolean;
    shippingSatang: number;
    codFeeSatang: number;
  },
): CartSummary {
  const t = priced.totals;
  const shippingDiscount = priced.result.shippingDiscountSatang;
  return {
    subtotalSatang: t.subtotalSatang,
    lines: priced.lines.map((l) => ({
      id: l.id,
      isGift: l.isGift,
      discountSatang: l.discountSatang,
    })),
    discounts: priced.discounts.map((d) => ({
      id: d.discountId,
      code: d.method === "code" ? d.code : null,
      title: d.title,
      titles: d.titles,
      automatic: d.method === "automatic",
      amountSatang: d.amountSatang - d.shippingSatang,
      shippingSatang: d.shippingSatang,
      freeShipping: d.class === "shipping",
      gift: d.type === "gift_with_purchase" || d.type === "free_gift",
    })),
    codes: priced.codes.map((c) =>
      c.ok
        ? {
            code: c.code,
            ok: true as const,
            amountSatang: c.amountSatang,
            freeShipping: c.freeShipping,
            gift: c.gift,
          }
        : { code: c.code, ok: false as const, reason: c.reason },
    ),
    goodsDiscountSatang: t.subtotalSatang - priced.goodsAfterDiscountSatang,
    shippingSatang: opts.shippingChosen ? opts.shippingSatang : null,
    shippingDiscountSatang: shippingDiscount,
    codFeeSatang: opts.codFeeSatang,
    discountSatang: t.discountSatang,
    taxSatang: t.taxSatang,
    taxIncludedSatang: t.taxIncludedSatang,
    totalSatang: t.totalSatang,
  };
}

/**
 * Code reasons that do not stop checkout: the code is fine but another
 * discount beat it, and the total shown already left it out.
 */
export const NON_BLOCKING_REASONS = new Set([
  "NOT_COMBINABLE",
  "BETTER_DISCOUNT_APPLIED",
]);

/** The first cart code checkout/start must refuse, if any. */
export function blockingCode(
  summary: Pick<CartSummary, "codes">,
): { code: string; reason: string } | null {
  for (const c of summary.codes) {
    if (!c.ok && !NON_BLOCKING_REASONS.has(c.reason))
      return { code: c.code, reason: c.reason };
  }
  return null;
}
