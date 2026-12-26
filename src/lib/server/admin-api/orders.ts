/**
 * Admin API order resource: queries and the wire shape.
 *
 * The shape follows the connector contract (api_version 2026-12-25).
 * Money is integer satang and copied from the frozen order row, never
 * recomputed. Customer details (email, names, phones, addresses, the
 * tax-invoice request) are only returned to keys holding
 * `customers:read`; without it those fields are null.
 *
 * `attribution` (additive, 0053) is the order's first/last-touch
 * marketing source, or null when the shopper gave no analytics consent
 * (and on POS, marketplace and older orders). Ad click ids inside it
 * are identifiers, so they are also gated on `customers:read`.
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
  lt,
  notInArray,
  or,
  type SQL,
} from "drizzle-orm";
import {
  shopOrderAdjustments,
  shopOrderItems,
  shopOrders,
} from "$plugins/shop/schema-cart";
import { shopFulfillments } from "$plugins/shop/schema-operations";
import { listMoneyRows } from "$plugins/shop/payment-ledger";
import { shopOrderTaxLines } from "$plugins/shop/schema-shipping-tax";
import {
  shopDiscountCodes,
  shopDiscountRedeemCodes,
  shopOrderDiscounts,
  shopOrderItemDiscounts,
} from "$plugins/shop/schema-discount";
import { shopProductVariants } from "$plugins/shop/schema";
import { AdminApiError } from "./errors";
import {
  parseOrderAttribution,
  type AttributionTouch,
} from "$lib/server/analytics/attribution";
import {
  type Page,
  type ListParams,
  pageFromRows,
  cursorWhere,
} from "./pagination";

export const FINANCIAL_STATUSES = [
  "pending",
  "paid",
  "partially_refunded",
  "refunded",
  "cancelled",
] as const;

type OrderRow = typeof shopOrders.$inferSelect;

type StoredAddress = {
  name?: string | null;
  line1?: string | null;
  line2?: string | null;
  city?: string | null;
  region?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
  phone?: string | null;
  entityName?: string | null;
  taxId?: string | null;
  branchCode?: string | null;
};

function parseAddress(json: string | null): StoredAddress | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json);
    return v && typeof v === "object" ? (v as StoredAddress) : null;
  } catch {
    return null;
  }
}

function wireAddress(a: StoredAddress | null) {
  if (!a) return null;
  return {
    name: a.name ?? null,
    line1: a.line1 ?? null,
    line2: a.line2 ?? null,
    district: a.city ?? null,
    province: a.region ?? null,
    postal_code: a.postalCode ?? null,
    country: a.countryCode ?? null,
    phone: a.phone ?? null,
  };
}

/** Postal-style single line, as printed on a Thai tax invoice. */
function oneLineAddress(a: StoredAddress): string | null {
  const parts = [a.line1, a.line2, a.city, a.region, a.postalCode]
    .map((p) => (p ?? "").trim())
    .filter(Boolean);
  return parts.length ? parts.join(" ") : null;
}

function discountKind(kind: string | null | undefined) {
  if (kind === "percent") return "percentage";
  if (kind === "fixed_satang") return "fixed";
  if (kind === "free_shipping") return "free_shipping";
  return null;
}

type WireDiscountValue = {
  kind: "percent" | "fixed";
  percent: number | null;
  fixed_satang: number | null;
  applies_on_each_item: boolean;
  max_discount_satang: number | null;
};

/** Stored value (contract or engine shape) → the contract's value. */
function wireValue(json: string | null | undefined): WireDiscountValue | null {
  if (!json) return null;
  try {
    const v = JSON.parse(json) as Record<string, unknown>;
    return {
      kind: v.kind === "percent" ? "percent" : "fixed",
      percent: (v.percent as number | null | undefined) ?? null,
      fixed_satang:
        ((v.fixed_satang ?? v.fixedSatang) as number | null | undefined) ??
        null,
      applies_on_each_item: Boolean(
        v.applies_on_each_item ?? v.appliesOnEachItem,
      ),
      max_discount_satang:
        ((v.max_discount_satang ?? v.maxDiscountSatang) as
          number | null | undefined) ?? null,
    };
  } catch {
    return null;
  }
}

/** A v1 row's value in the contract's shape. */
function v1WireValue(
  d: typeof shopDiscountCodes.$inferSelect,
): WireDiscountValue | null {
  if (d.kind === "percent")
    return {
      kind: "percent",
      percent: d.valuePercent ?? null,
      fixed_satang: null,
      applies_on_each_item: false,
      max_discount_satang: null,
    };
  if (d.kind === "fixed_satang")
    return {
      kind: "fixed",
      percent: null,
      fixed_satang: d.valueSatang ?? null,
      applies_on_each_item: false,
      max_discount_satang: null,
    };
  return null;
}

/** The v1 `discount.kind` of a promotions-engine type. */
function engineKind(
  type: string,
  value: WireDiscountValue | null,
): string | null {
  if (type === "free_shipping") return "free_shipping";
  if (type === "amount_off_order" && value)
    return value.kind === "percent" ? "percentage" : "fixed";
  return type;
}

export type OrderFilters = {
  financialStatus: string[] | null;
  channelsInclude: string[] | null;
  channelsExclude: string[] | null;
};

/** Parse `financial_status` and `channel` (with `-x` exclusions). */
export function parseOrderFilters(url: URL): OrderFilters {
  const list = (name: string) => {
    const raw = url.searchParams.get(name);
    if (raw === null) return null;
    return raw
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
  };
  const fs = list("financial_status");
  if (fs) {
    const bad = fs.filter(
      (s) => !(FINANCIAL_STATUSES as readonly string[]).includes(s),
    );
    if (bad.length) {
      throw new AdminApiError(
        400,
        "invalid_request",
        `Unknown financial_status: ${bad.join(", ")}.`,
        {
          param: "financial_status",
          allowed: FINANCIAL_STATUSES,
        },
      );
    }
  }
  const ch = list("channel");
  const include = ch?.filter((c) => !c.startsWith("-")) ?? [];
  const exclude =
    ch?.filter((c) => c.startsWith("-")).map((c) => c.slice(1)) ?? [];
  return {
    financialStatus: fs && fs.length ? fs : null,
    channelsInclude: include.length ? include : null,
    channelsExclude: exclude.length ? exclude : null,
  };
}

export async function listOrders(
  d1: D1Database,
  params: ListParams,
  filters: OrderFilters,
  opts: { includeCustomer: boolean },
): Promise<Page<unknown>> {
  const db = drizzle(d1);
  const where: SQL[] = [];
  if (params.updatedSince)
    where.push(gte(shopOrders.updatedAt, params.updatedSince));
  if (filters.financialStatus) {
    where.push(
      inArray(
        shopOrders.financialStatus,
        filters.financialStatus as OrderRow["financialStatus"][],
      ),
    );
  }
  if (filters.channelsInclude)
    where.push(inArray(shopOrders.channel, filters.channelsInclude));
  if (filters.channelsExclude)
    where.push(notInArray(shopOrders.channel, filters.channelsExclude));
  const cw = cursorWhere(params, shopOrders.updatedAt, shopOrders.id, {
    gt,
    lt,
    eq,
    and,
    or,
  });
  if (cw) where.push(cw);

  const ascending = params.order === "asc";
  const rows = await db
    .select()
    .from(shopOrders)
    .where(where.length ? and(...where) : undefined)
    .orderBy(
      ascending ? asc(shopOrders.updatedAt) : desc(shopOrders.updatedAt),
      ascending ? asc(shopOrders.id) : desc(shopOrders.id),
    )
    .limit(params.limit + 1)
    .all();

  const page = pageFromRows(rows, params, (r) => ({ u: r.updatedAt, i: r.id }));
  const data = await serializeOrders(d1, page.rows, opts);
  return { data, has_more: page.has_more, next_cursor: page.next_cursor };
}

/** Look an order up by id or by its `KHP-…` number. */
export async function getOrderRow(
  d1: D1Database,
  idOrNumber: string,
): Promise<OrderRow | null> {
  const db = drizzle(d1);
  const row = await db
    .select()
    .from(shopOrders)
    .where(
      or(eq(shopOrders.id, idOrNumber), eq(shopOrders.orderNumber, idOrNumber)),
    )
    .limit(1)
    .get();
  return row ?? null;
}

export async function serializeOrders(
  d1: D1Database,
  rows: OrderRow[],
  opts: { includeCustomer: boolean },
): Promise<unknown[]> {
  if (rows.length === 0) return [];
  const db = drizzle(d1);
  const ids = rows.map((r) => r.id);

  const [items, adjustments, fulfillments, taxLines, payments] =
    await Promise.all([
      db
        .select()
        .from(shopOrderItems)
        .where(inArray(shopOrderItems.orderId, ids))
        .orderBy(asc(shopOrderItems.id))
        .all(),
      db
        .select()
        .from(shopOrderAdjustments)
        .where(
          and(
            inArray(shopOrderAdjustments.orderId, ids),
            inArray(shopOrderAdjustments.kind, [
              "refund_full",
              "refund_partial",
            ]),
          ),
        )
        .orderBy(
          asc(shopOrderAdjustments.createdAt),
          asc(shopOrderAdjustments.id),
        )
        .all(),
      db
        .select()
        .from(shopFulfillments)
        .where(inArray(shopFulfillments.orderId, ids))
        .orderBy(asc(shopFulfillments.fulfilledAt), asc(shopFulfillments.id))
        .all(),
      db
        .select()
        .from(shopOrderTaxLines)
        .where(inArray(shopOrderTaxLines.orderId, ids))
        .all(),
      // Payment ledger: money that arrived (succeeded + unapplied rows);
      // pending and failed attempts are noise for an ERP.
      listMoneyRows(d1, ids),
    ]);

  const variantIds = [
    ...new Set(items.map((i) => i.variantId).filter((v): v is string => !!v)),
  ];
  const variants = variantIds.length
    ? await db
        .select({
          id: shopProductVariants.id,
          taxable: shopProductVariants.taxable,
          requiresShipping: shopProductVariants.requiresShipping,
        })
        .from(shopProductVariants)
        .where(inArray(shopProductVariants.id, variantIds))
        .all()
    : [];
  const variantById = new Map(variants.map((v) => [v.id, v]));

  // 0072: every discount an order applied, and their per-line split.
  const orderDiscounts = await db
    .select()
    .from(shopOrderDiscounts)
    .where(inArray(shopOrderDiscounts.orderId, ids))
    .orderBy(asc(shopOrderDiscounts.position))
    .all();
  const itemDiscounts = orderDiscounts.length
    ? await db
        .select()
        .from(shopOrderItemDiscounts)
        .where(
          inArray(
            shopOrderItemDiscounts.orderDiscountId,
            orderDiscounts.map((d) => d.id),
          ),
        )
        .all()
    : [];
  const redeemIds = [
    ...new Set(
      orderDiscounts.map((d) => d.redeemCodeId).filter((v): v is string => !!v),
    ),
  ];
  const redeemRefById = new Map(
    (redeemIds.length
      ? await db
          .select({
            id: shopDiscountRedeemCodes.id,
            externalRef: shopDiscountRedeemCodes.externalRef,
          })
          .from(shopDiscountRedeemCodes)
          .where(inArray(shopDiscountRedeemCodes.id, redeemIds))
          .all()
      : []
    ).map((r) => [r.id, r.externalRef ?? null]),
  );

  const discountIds = [
    ...new Set([
      ...rows.map((r) => r.discountId).filter((v): v is string => !!v),
      ...orderDiscounts.map((d) => d.discountId),
    ]),
  ];
  const discounts = discountIds.length
    ? await db
        .select()
        .from(shopDiscountCodes)
        .where(inArray(shopDiscountCodes.id, discountIds))
        .all()
    : [];
  const discountById = new Map(discounts.map((d) => [d.id, d]));

  const group = <T extends { orderId: string }>(list: T[]) => {
    const m = new Map<string, T[]>();
    for (const x of list) {
      const arr = m.get(x.orderId) ?? [];
      arr.push(x);
      m.set(x.orderId, arr);
    }
    return m;
  };
  const itemsBy = group(items);
  const orderDiscountsBy = group(orderDiscounts);
  const allocationsByItem = new Map<
    string,
    { order_discount_id: string; amount_satang: number }[]
  >();
  for (const a of itemDiscounts) {
    const arr = allocationsByItem.get(a.orderItemId) ?? [];
    arr.push({
      order_discount_id: a.orderDiscountId,
      amount_satang: a.amountSatang,
    });
    allocationsByItem.set(a.orderItemId, arr);
  }
  const refundsBy = group(adjustments);
  const fulfilBy = group(fulfillments);
  const taxBy = group(taxLines);
  const paymentsBy = group(payments);

  return rows.map((o) => {
    const oItems = itemsBy.get(o.id) ?? [];
    const oRefunds = refundsBy.get(o.id) ?? [];
    const oTax = taxBy.get(o.id) ?? [];
    const oPayments = paymentsBy.get(o.id) ?? [];
    const paidLedger = oPayments
      .filter((p) => p.status === "succeeded")
      .reduce((sum, p) => sum + p.amountSatang, 0);
    // 0059: money that arrived but was not applied, not yet resolved —
    // a refund-due liability for the ERP.
    const unappliedOpen = oPayments
      .filter((p) => p.status === "unapplied" && !p.resolvedAt)
      .reduce((sum, p) => sum + p.amountSatang, 0);
    const inclusive = o.taxMode === "inclusive";
    // Refunds are stored negative in the ledger; the API reports them positive.
    const refunded = oRefunds.reduce((s, r) => s + Math.abs(r.amountSatang), 0);
    const shippingAddr = parseAddress(o.shippingAddressJson);
    const billingAddr = parseAddress(o.billingAddressJson);
    const disc = o.discountId ? discountById.get(o.discountId) : undefined;

    // Contract §5: one entry per applied discount. An order written
    // before the promotions engine gets one synthesised entry from its
    // single discount, its lines' allocations pointing at it.
    const engineRows = orderDiscountsBy.get(o.id) ?? [];
    const legacyId = `odl_${o.id}`;
    const wireDiscounts = engineRows.length
      ? engineRows.map((d) => {
          const row = discountById.get(d.discountId);
          return {
            id: d.id,
            discount_id: d.discountId,
            external_id: row?.externalId ?? null,
            code: d.method === "code" ? d.code : null,
            code_external_ref: d.redeemCodeId
              ? (redeemRefById.get(d.redeemCodeId) ?? null)
              : null,
            title: d.title ?? row?.title ?? row?.description ?? null,
            type: d.type,
            class: d.discountClass,
            value: wireValue(d.valueJson),
            amount_satang: d.amountSatang,
            campaign_id: row?.campaignId ?? null,
          };
        })
      : o.discountId && o.discountSatang > 0
        ? [
            {
              id: legacyId,
              discount_id: o.discountId,
              external_id: disc?.externalId ?? null,
              code:
                disc?.method === "automatic"
                  ? null
                  : (o.discountCodeSnapshot ?? null),
              code_external_ref: null,
              title: disc?.description ?? null,
              type:
                disc?.kind === "free_shipping"
                  ? "free_shipping"
                  : "amount_off_order",
              class: disc?.kind === "free_shipping" ? "shipping" : "order",
              value: disc ? v1WireValue(disc) : null,
              amount_satang: o.discountSatang,
              campaign_id: disc?.campaignId ?? null,
            },
          ]
        : [];
    const primaryEngine = engineRows.find((d) => d.discountId === o.discountId);
    const primaryValue = primaryEngine
      ? wireValue(primaryEngine.valueJson)
      : null;

    // Tax lines grouped by (name, rate); the shipping part is the lines
    // not tied to an order item.
    const taxGroups = new Map<
      string,
      {
        name: string;
        rate_bps: number | null;
        amount_satang: number;
        inclusive: boolean;
      }
    >();
    let shippingTax = 0;
    const lineTax = new Map<string, number>();
    for (const t of oTax) {
      const rateBps = t.ratePct == null ? null : Math.round(t.ratePct * 100);
      const k = `${t.name}|${rateBps}`;
      const g = taxGroups.get(k) ?? {
        name: t.name,
        rate_bps: rateBps,
        amount_satang: 0,
        inclusive,
      };
      g.amount_satang += t.amountSatang;
      taxGroups.set(k, g);
      if (t.orderItemId)
        lineTax.set(
          t.orderItemId,
          (lineTax.get(t.orderItemId) ?? 0) + t.amountSatang,
        );
      else shippingTax += t.amountSatang;
    }

    const customerVisible = opts.includeCustomer;
    const taxInvoiceRequest =
      customerVisible && billingAddr?.taxId
        ? {
            requested_at: o.createdAt,
            buyer_name: billingAddr.entityName || billingAddr.name || null,
            tax_id: billingAddr.taxId,
            branch: billingAddr.branchCode ?? null,
            address: oneLineAddress(billingAddr),
            email: o.email ?? null,
            issued_number: null,
            issued_at: null,
          }
        : null;

    return {
      id: o.id,
      order_number: o.orderNumber,
      channel: o.channel,
      origin_connector: null,
      external_source: o.externalSource ?? null,
      external_id: o.externalId ?? null,
      currency: "THB",
      email: customerVisible ? (o.email ?? null) : null,
      customer: customerVisible
        ? {
            name: shippingAddr?.name ?? billingAddr?.name ?? null,
            phone: shippingAddr?.phone ?? billingAddr?.phone ?? null,
            user_id: o.userId ?? null,
          }
        : null,
      financial_status: o.financialStatus,
      fulfillment_status: o.fulfillmentStatus,
      return_status: o.returnStatus ?? null,
      tax_mode: o.taxMode,
      amounts: {
        subtotal_satang: o.subtotalSatang,
        discount_satang: o.discountSatang,
        shipping_satang: o.shippingSatang,
        // 0072: the part of discount_satang paid against shipping.
        shipping_discount_satang: o.shippingDiscountSatang ?? 0,
        tax_satang: o.taxSatang,
        tax_included_satang: o.taxIncludedSatang,
        total_satang: o.totalSatang,
        refunded_satang: refunded,
        net_paid_satang: o.paidAt ? o.totalSatang - refunded : 0,
        // 0058: Σ succeeded payment rows (see `payments`). Equals
        // total_satang for an order paid once; net_paid_satang keeps
        // its meaning (total − refunded) for existing consumers.
        paid_satang: paidLedger,
        unapplied_satang: unappliedOpen,
        // 0061 (PR 7): the part of shipping_satang that is the
        // cash-on-delivery fee. 0 for every other order.
        cod_fee_satang: o.codFeeSatang ?? 0,
      },
      discount: primaryEngine
        ? {
            code: o.discountCodeSnapshot ?? null,
            kind: engineKind(primaryEngine.type, primaryValue),
            value: primaryValue
              ? primaryValue.kind === "percent"
                ? primaryValue.percent
                : primaryValue.fixed_satang
              : null,
          }
        : o.discountCodeSnapshot || disc
          ? {
              code: o.discountCodeSnapshot ?? disc?.code ?? null,
              kind: discountKind(disc?.kind),
              value: disc
                ? disc.kind === "percent"
                  ? (disc.valuePercent ?? null)
                  : (disc.valueSatang ?? null)
                : null,
            }
          : null,
      discounts: wireDiscounts,
      attribution: wireAttribution(o.attributionJson, customerVisible),
      lines: oItems.map((i) => {
        const v = i.variantId ? variantById.get(i.variantId) : undefined;
        return {
          id: i.id,
          sku: i.skuSnapshot ?? null,
          variant_id: i.variantId ?? null,
          title: i.titleSnapshot,
          quantity: i.quantity,
          unit_price_satang: i.priceSnapshotSatang,
          line_subtotal_satang: i.lineSubtotalSatang,
          discount_allocated_satang: i.discountAllocatedSatang ?? 0,
          discount_allocations: engineRows.length
            ? (allocationsByItem.get(i.id) ?? [])
            : (i.discountAllocatedSatang ?? 0) > 0 && wireDiscounts.length
              ? [
                  {
                    order_discount_id: legacyId,
                    amount_satang: i.discountAllocatedSatang ?? 0,
                  },
                ]
              : [],
          is_gift: Boolean(i.isGift),
          line_tax_satang: i.lineTaxSatang ?? lineTax.get(i.id) ?? 0,
          taxable: v?.taxable ?? true,
          requires_shipping: v?.requiresShipping ?? true,
        };
      }),
      tax_lines: [...taxGroups.values()],
      shipping: {
        method: null,
        amount_satang: o.shippingSatang,
        discount_satang: o.shippingDiscountSatang ?? 0,
        tax_satang: shippingTax,
        address: customerVisible ? wireAddress(shippingAddr) : null,
      },
      billing_address: customerVisible ? wireAddress(billingAddr) : null,
      tax_invoice_request: taxInvoiceRequest,
      payment: o.providerName
        ? {
            provider: o.providerName,
            charge_id: o.providerChargeId ?? null,
            method: o.paymentMethod ?? null,
            paid_at: o.paidAt ?? null,
          }
        : null,
      payments: oPayments.map((p) => ({
        id: p.id,
        kind: p.kind,
        provider: p.provider,
        method: p.method ?? null,
        status: p.status,
        amount_satang: p.amountSatang,
        currency: p.currency,
        fee_satang: p.feeSatang ?? null,
        provider_charge_id: p.providerChargeId ?? null,
        reference: p.reference ?? null,
        settlement_ref: p.settlementRef ?? null,
        captured_at: p.processedAt ?? null,
        created_at: p.createdAt,
        resolved_at: p.resolvedAt ?? null,
      })),
      fulfillments: (fulfilBy.get(o.id) ?? []).map((f) => ({
        id: f.id,
        carrier: f.carrier ?? null,
        tracking_number: f.trackingNumber ?? null,
        fulfilled_at: f.fulfilledAt,
        line_ids: null,
      })),
      refunds: oRefunds.map((r, idx) => ({
        id: r.id,
        seq: idx + 1,
        kind: r.kind,
        amount_satang: Math.abs(r.amountSatang),
        reason: r.reason ?? null,
        provider_refund_id: r.providerRefundId ?? null,
        created_at: r.createdAt,
        lines: null,
        restock: null,
      })),
      created_at: o.createdAt,
      updated_at: o.updatedAt,
      paid_at: o.paidAt ?? null,
      fulfilled_at: o.fulfilledAt ?? null,
      delivered_at: o.deliveredAt ?? null,
      cancelled_at: o.cancelledAt ?? null,
      refunded_at: o.refundedAt ?? null,
    };
  });
}

function wireTouch(t: AttributionTouch | null, withClickId: boolean) {
  if (!t) return null;
  return {
    channel: t.channel,
    source: t.source,
    medium: t.medium,
    campaign: t.campaign,
    content: t.content,
    term: t.term,
    referrer_host: t.referrer_host,
    landing_path: t.landing_path,
    click_id_type: t.click_id_type,
    click_id: withClickId ? t.click_id : null,
    at: t.at,
  };
}

/** The order's attribution on the wire; null when none was captured. */
export function wireAttribution(
  raw: string | null | undefined,
  customerVisible: boolean,
) {
  const a = parseOrderAttribution(raw);
  if (!a || (!a.first_touch && !a.last_touch)) return null;
  return {
    first_touch: wireTouch(a.first_touch, customerVisible),
    last_touch: wireTouch(a.last_touch, customerVisible),
    discount_code: a.discount_code,
    referring_article_id: a.referring_article_id,
  };
}
