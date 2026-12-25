/**
 * Marketing report: revenue, orders and AOV by channel, source,
 * campaign or discount code, for /admin/reports/marketing.
 *
 * Semantics (kept in line with finance-report.ts):
 *
 *   - Online-store orders only (`channel = 'online_store'`). POS and
 *     marketplace orders have no web attribution and would only swell
 *     the "not tracked" row.
 *   - An order counts on the UTC day it was created, and only when money
 *     was collected: financial_status IN ('paid', 'partially_refunded',
 *     'refunded').
 *   - revenue  = Σ total_satang (what the customer paid, incl. shipping
 *                and tax added on top).
 *   - refunds  = Σ refund ledger rows of those orders (any date).
 *   - net      = revenue − refunds.
 *   - AOV      = revenue / orders, rounded to the satang.
 *   - Attribution model: `last` (last non-direct touch, the default) or
 *     `first` touch, read from shop_orders.attribution_json. Orders with
 *     no attribution (no analytics consent, or placed before 0053) are
 *     grouped under a null key, shown as "not tracked".
 *   - `discount` groups by the code used (discount_code_snapshot),
 *     which is order data, not tracking, so it covers every order.
 */
import { resolveReportRange } from "./finance-report";

export { resolveReportRange };

export type MarketingDimension = "channel" | "source" | "campaign" | "discount";
export type AttributionModel = "last" | "first";

export const MARKETING_DIMENSIONS: readonly MarketingDimension[] = [
  "channel",
  "source",
  "campaign",
  "discount",
];

export type MarketingRow = {
  /** Group key; null = not tracked / no code. */
  key: string | null;
  /** Medium, when grouping by source. */
  medium: string | null;
  orders: number;
  revenueSatang: number;
  refundSatang: number;
  netSatang: number;
  aovSatang: number;
};

export type MarketingReport = {
  from: string;
  to: string;
  by: MarketingDimension;
  model: AttributionModel;
  totals: Omit<MarketingRow, "key" | "medium"> & {
    /** Orders carrying attribution (consented visitors). */
    attributedOrders: number;
  };
  /** Sorted by revenue, highest first. */
  rows: MarketingRow[];
};

export function parseDimension(raw: string | null): MarketingDimension {
  return MARKETING_DIMENSIONS.includes(raw as MarketingDimension)
    ? (raw as MarketingDimension)
    : "channel";
}

export function parseModel(raw: string | null): AttributionModel {
  return raw === "first" ? "first" : "last";
}

function keySql(
  by: MarketingDimension,
  model: AttributionModel,
): {
  key: string;
  medium: string;
} {
  const touch = model === "first" ? "$.first_touch" : "$.last_touch";
  const j = (field: string) =>
    `json_extract(attribution_json, '${touch}.${field}')`;
  switch (by) {
    case "channel":
      return { key: j("channel"), medium: "NULL" };
    case "source":
      return { key: j("source"), medium: j("medium") };
    case "campaign":
      return { key: j("campaign"), medium: "NULL" };
    case "discount":
      return { key: "NULLIF(discount_code_snapshot, '')", medium: "NULL" };
  }
}

const aov = (revenue: number, orders: number) =>
  orders > 0 ? Math.round(revenue / orders) : 0;

export async function buildMarketingReport(
  d1: D1Database,
  opts: {
    from: string;
    to: string;
    by: MarketingDimension;
    model: AttributionModel;
  },
): Promise<MarketingReport> {
  const { key, medium } = keySql(opts.by, opts.model);
  // `key`/`medium` are built from fixed literals above, never from input.
  const rows = await d1
    .prepare(
      `WITH o AS (
         SELECT id, total_satang, attribution_json, discount_code_snapshot,
                (SELECT COALESCE(SUM(ABS(a.amount_satang)), 0)
                   FROM shop_order_adjustments a
                  WHERE a.order_id = shop_orders.id
                    AND a.kind IN ('refund_full', 'refund_partial')) AS refunds
           FROM shop_orders
          WHERE channel = 'online_store'
            AND financial_status IN ('paid', 'partially_refunded', 'refunded')
            AND substr(created_at, 1, 10) BETWEEN ?1 AND ?2
       )
       SELECT ${key} AS k,
              ${medium} AS m,
              COUNT(*) AS orders,
              SUM(total_satang) AS revenue,
              SUM(refunds) AS refunds,
              SUM(CASE WHEN attribution_json IS NOT NULL THEN 1 ELSE 0 END) AS attributed
         FROM o
        GROUP BY k, m
        ORDER BY revenue DESC, k ASC`,
    )
    .bind(opts.from, opts.to)
    .all<{
      k: string | null;
      m: string | null;
      orders: number;
      revenue: number | null;
      refunds: number | null;
      attributed: number;
    }>();

  const out: MarketingRow[] = rows.results.map((r) => {
    const revenue = r.revenue ?? 0;
    const refunds = r.refunds ?? 0;
    return {
      key: r.k ?? null,
      medium: r.m ?? null,
      orders: r.orders,
      revenueSatang: revenue,
      refundSatang: refunds,
      netSatang: revenue - refunds,
      aovSatang: aov(revenue, r.orders),
    };
  });

  const orders = out.reduce((s, r) => s + r.orders, 0);
  const revenue = out.reduce((s, r) => s + r.revenueSatang, 0);
  const refunds = out.reduce((s, r) => s + r.refundSatang, 0);
  const attributed = rows.results.reduce((s, r) => s + (r.attributed ?? 0), 0);

  return {
    from: opts.from,
    to: opts.to,
    by: opts.by,
    model: opts.model,
    totals: {
      orders,
      revenueSatang: revenue,
      refundSatang: refunds,
      netSatang: revenue - refunds,
      aovSatang: aov(revenue, orders),
      attributedOrders: attributed,
    },
    rows: out,
  };
}

/** Spreadsheet formula guard: a cell starting with = + - @ is quoted text. */
function csvCell(value: string | number | null): string {
  if (value === null) return "";
  let s = String(value);
  if (typeof value === "string" && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

/**
 * CSV export: one row per group plus a TOTAL row. Amounts are integer
 * satang, as in the finance export. A null key is written as
 * "(not tracked)" / "(no code)".
 */
export function marketingReportToCsv(report: MarketingReport): string {
  const dim = report.by === "discount" ? "discount_code" : report.by;
  const header = [
    dim,
    ...(report.by === "source" ? ["medium"] : []),
    "orders",
    "revenue_satang",
    "refunds_satang",
    "net_satang",
    "aov_satang",
  ];
  const empty = report.by === "discount" ? "(no code)" : "(not tracked)";
  const line = (
    key: string,
    medium: string | null,
    r: Omit<MarketingRow, "key" | "medium">,
  ) =>
    [
      key,
      ...(report.by === "source" ? [medium] : []),
      r.orders,
      r.revenueSatang,
      r.refundSatang,
      r.netSatang,
      r.aovSatang,
    ]
      .map(csvCell)
      .join(",");
  return [
    header.join(","),
    ...report.rows.map((r) => line(r.key ?? empty, r.medium, r)),
    line("TOTAL", null, report.totals),
  ].join("\n");
}
