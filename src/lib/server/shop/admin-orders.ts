/**
 * The admin orders index query (IndexTable v2).
 *
 * One parser for the list's query string and one WHERE builder, shared
 * by the list loader and the order page's previous / next links, so
 * "next order" always means "next row of the list I came from".
 *
 * Read-only presentation code: no money or state logic lives here.
 * Every filter value is checked against a literal whitelist before it
 * reaches a bound SQL parameter; the free-text search is a bound LIKE
 * pattern with wildcards escaped.
 */
import {
  and,
  eq,
  gte,
  inArray,
  lt,
  notInArray,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { DrizzleD1Database } from "drizzle-orm/d1";
import { shopOrders } from "$plugins/shop/schema-cart";

/** Status tabs. "" (All) is the default and has no value. */
export const ORDER_VIEWS = [
  "unfulfilled",
  "unpaid",
  "open",
  "closed",
  "refund_due",
] as const;
export type OrderView = (typeof ORDER_VIEWS)[number];

export const PAYMENT_VALUES = [
  "pending",
  "paid",
  "partially_refunded",
  "refunded",
  "cancelled",
] as const;
export const FULFILLMENT_VALUES = [
  "unfulfilled",
  "fulfilled",
  "delivered",
] as const;
/** Legacy single-status filter (`?status=`), still accepted for old links. */
export const LEGACY_STATUS_VALUES = [
  "pending",
  "paid",
  "fulfilled",
  "delivered",
  "refunded",
  "cancelled",
] as const;
export const DATE_PRESETS = ["today", "7d", "30d", "month"] as const;

export const ORDER_PAGE_SIZE = 50;
/**
 * Rows loaded when the list is sorted by a column other than the
 * default (newest first): the sort runs in memory over at most this
 * many matching rows. The default order pages in SQL and has no cap.
 */
export const ORDER_SORT_CAP = 1000;

export type OrderListQuery = {
  view: OrderView | null;
  payment: (typeof PAYMENT_VALUES)[number] | null;
  fulfillment: (typeof FULFILLMENT_VALUES)[number] | null;
  status: (typeof LEGACY_STATUS_VALUES)[number] | null;
  /** Half-open ISO range [from, to) in UTC, or null for any date. */
  date: { from: string; to: string } | null;
  q: string;
};

function pick<T extends readonly string[]>(
  list: T,
  raw: string | null,
): T[number] | null {
  return raw && (list as readonly string[]).includes(raw)
    ? (raw as T[number])
    : null;
}

/** The admin works in Bangkok time (UTC+7, no DST); see $lib/i18n/format. */
const TZ_OFFSET_MS = 7 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** UTC instant of local midnight for the local day containing `t`. */
function localMidnight(t: number): number {
  return Math.floor((t + TZ_OFFSET_MS) / DAY_MS) * DAY_MS - TZ_OFFSET_MS;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function localDateStart(iso: string): number | null {
  if (!ISO_DATE.test(iso)) return null;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isNaN(t) ? null : t - TZ_OFFSET_MS;
}

/**
 * `date` param → UTC range. Presets: `today`, `7d` (today and the six
 * days before), `30d`, `month` (this calendar month). Custom ranges are
 * `YYYY-MM-DD..YYYY-MM-DD`, both ends inclusive local days; either end
 * may be empty for an open range.
 */
export function parseDateRange(
  raw: string | null,
  now: Date = new Date(),
): { from: string; to: string } | null {
  if (!raw) return null;
  const today = localMidnight(now.getTime());
  const iso = (t: number) => new Date(t).toISOString();
  switch (raw) {
    case "today":
      return { from: iso(today), to: iso(today + DAY_MS) };
    case "7d":
      return { from: iso(today - 6 * DAY_MS), to: iso(today + DAY_MS) };
    case "30d":
      return { from: iso(today - 29 * DAY_MS), to: iso(today + DAY_MS) };
    case "month": {
      const local = new Date(today + TZ_OFFSET_MS);
      const start =
        Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - TZ_OFFSET_MS;
      const end =
        Date.UTC(local.getUTCFullYear(), local.getUTCMonth() + 1, 1) -
        TZ_OFFSET_MS;
      return { from: iso(start), to: iso(end) };
    }
  }
  const m = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/.exec(raw);
  if (!m || (!m[1] && !m[2])) return null;
  const from = m[1] ? localDateStart(m[1]) : 0;
  const toStart = m[2] ? localDateStart(m[2]) : null;
  if (from === null || (m[2] && toStart === null)) return null;
  const to = toStart === null ? Date.UTC(9999, 0, 1) : toStart + DAY_MS;
  if (to <= from) return null;
  return { from: iso(from), to: iso(to) };
}

export function parseOrderListQuery(
  params: URLSearchParams,
  now: Date = new Date(),
): OrderListQuery {
  return {
    view: pick(ORDER_VIEWS, params.get("view")),
    payment: pick(PAYMENT_VALUES, params.get("payment")),
    fulfillment: pick(FULFILLMENT_VALUES, params.get("fulfillment")),
    status: pick(LEGACY_STATUS_VALUES, params.get("status")),
    date: parseDateRange(params.get("date"), now),
    q: (params.get("q") ?? "").trim().slice(0, 100),
  };
}

function escapeLike(s: string): string {
  return s.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/**
 * Money owed back to the customer (0059): an `unapplied` payment row
 * nobody has resolved yet — a capture that landed on a cancelled order,
 * a wrong amount or a second payment. The order's own status does not
 * change, so without this the order looks like any other cancelled one.
 * Same rule as `unappliedSatang()` in the payment ledger.
 */
export const REFUND_DUE_SQL = sql`EXISTS (SELECT 1 FROM shop_payment_transactions pt WHERE pt.order_id = ${shopOrders.id} AND pt.status = 'unapplied' AND pt.resolved_at IS NULL)`;

/** Tab definitions as SQL, shared by the WHERE clause and the counts. */
function viewCondition(view: OrderView): SQL {
  switch (view) {
    // Work for the warehouse: money in, nothing shipped yet.
    case "unfulfilled":
      return and(
        inArray(shopOrders.financialStatus, ["paid", "partially_refunded"]),
        eq(shopOrders.fulfillmentStatus, "unfulfilled"),
      )!;
    case "unpaid":
      return eq(shopOrders.financialStatus, "pending");
    // Still needs someone: not delivered, refunded or cancelled.
    case "open":
      return notInArray(shopOrders.status, [
        "delivered",
        "refunded",
        "cancelled",
      ]);
    case "closed":
      return inArray(shopOrders.status, ["delivered", "refunded", "cancelled"]);
    case "refund_due":
      return REFUND_DUE_SQL;
  }
}

export function orderListWhere(q: OrderListQuery): SQL | undefined {
  const parts: SQL[] = [];
  if (q.view) parts.push(viewCondition(q.view));
  if (q.status) parts.push(eq(shopOrders.status, q.status));
  if (q.payment) parts.push(eq(shopOrders.financialStatus, q.payment));
  if (q.fulfillment)
    parts.push(eq(shopOrders.fulfillmentStatus, q.fulfillment));
  if (q.date) {
    parts.push(gte(shopOrders.createdAt, q.date.from));
    parts.push(lt(shopOrders.createdAt, q.date.to));
  }
  if (q.q) {
    const pattern = `%${escapeLike(q.q.toLowerCase())}%`;
    parts.push(
      or(
        sql`lower(${shopOrders.orderNumber}) LIKE ${pattern} ESCAPE '\\'`,
        sql`lower(${shopOrders.email}) LIKE ${pattern} ESCAPE '\\'`,
        // Customer name and phone live in the address JSON.
        sql`lower(coalesce(${shopOrders.shippingAddressJson}, '')) LIKE ${pattern} ESCAPE '\\'`,
      )!,
    );
  }
  return parts.length ? and(...parts) : undefined;
}

/** What one row of the index needs; the full order stays on the detail page. */
export type OrderListRow = {
  id: string;
  orderNumber: string;
  email: string;
  status: string;
  financialStatus: string;
  fulfillmentStatus: string;
  returnStatus: string | null;
  channel: string;
  totalSatang: number;
  createdAt: string;
  /** From the shipping address, when there is one. */
  customerName: string | null;
  itemCount: number;
  /** Unresolved unapplied money, in satang; > 0 = refund due. */
  refundDueSatang: number;
};

const listColumns = {
  id: shopOrders.id,
  orderNumber: shopOrders.orderNumber,
  email: shopOrders.email,
  status: shopOrders.status,
  financialStatus: shopOrders.financialStatus,
  fulfillmentStatus: shopOrders.fulfillmentStatus,
  returnStatus: shopOrders.returnStatus,
  channel: shopOrders.channel,
  totalSatang: shopOrders.totalSatang,
  createdAt: shopOrders.createdAt,
  customerName: sql<
    string | null
  >`json_extract(${shopOrders.shippingAddressJson}, '$.name')`,
  // Qualified by table name: inside the subquery a bare `id` would bind
  // to shop_order_items.id.
  itemCount: sql<number>`coalesce((SELECT sum(oi.quantity) FROM shop_order_items oi WHERE oi.order_id = shop_orders.id), 0)`,
  refundDueSatang: sql<number>`coalesce((SELECT sum(pt.amount_satang) FROM shop_payment_transactions pt WHERE pt.order_id = shop_orders.id AND pt.status = 'unapplied' AND pt.resolved_at IS NULL), 0)`,
};

type Db = DrizzleD1Database<Record<string, unknown>>;

/** Matching rows, newest first, paged in SQL. */
export async function listOrderRows(
  db: Db,
  q: OrderListQuery,
  opts: { limit: number; offset: number },
): Promise<OrderListRow[]> {
  return (await db
    .select(listColumns)
    .from(shopOrders)
    .where(orderListWhere(q))
    .orderBy(sql`${shopOrders.createdAt} DESC, ${shopOrders.id} DESC`)
    .limit(opts.limit)
    .offset(opts.offset)
    .all()) as OrderListRow[];
}

export async function countOrders(db: Db, q: OrderListQuery): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(shopOrders)
    .where(orderListWhere(q))
    .all();
  return Number(row?.n ?? 0);
}

/** Per-tab counts over all orders (tabs are independent of the filters). */
export async function countOrderViews(
  db: Db,
): Promise<Record<"all" | OrderView, number>> {
  const sum = (c: SQL) =>
    sql<number>`coalesce(sum(CASE WHEN ${c} THEN 1 ELSE 0 END), 0)`;
  const [row] = await db
    .select({
      all: sql<number>`count(*)`,
      unfulfilled: sum(viewCondition("unfulfilled")),
      unpaid: sum(viewCondition("unpaid")),
      open: sum(viewCondition("open")),
      closed: sum(viewCondition("closed")),
      refund_due: sum(viewCondition("refund_due")),
    })
    .from(shopOrders)
    .all();
  return {
    all: Number(row?.all ?? 0),
    unfulfilled: Number(row?.unfulfilled ?? 0),
    unpaid: Number(row?.unpaid ?? 0),
    open: Number(row?.open ?? 0),
    closed: Number(row?.closed ?? 0),
    refund_due: Number(row?.refund_due ?? 0),
  };
}

/**
 * Previous / next order for the order page, in the order of the list
 * the operator came from (`from` = that list's query string; empty =
 * all orders, newest first). Ids only, capped at ORDER_SORT_CAP rows.
 * "Previous" is the row above (newer), "next" the row below.
 */
export async function orderNeighbours(
  db: Db,
  from: string,
  orderId: string,
  now: Date = new Date(),
): Promise<{
  prev: { id: string; orderNumber: string } | null;
  next: { id: string; orderNumber: string } | null;
  position: number | null;
  total: number;
}> {
  const q = parseOrderListQuery(new URLSearchParams(from), now);
  const rows = await db
    .select({ id: shopOrders.id, orderNumber: shopOrders.orderNumber })
    .from(shopOrders)
    .where(orderListWhere(q))
    .orderBy(sql`${shopOrders.createdAt} DESC, ${shopOrders.id} DESC`)
    .limit(ORDER_SORT_CAP)
    .all();
  const i = rows.findIndex((r) => r.id === orderId);
  if (i === -1)
    return { prev: null, next: null, position: null, total: rows.length };
  return {
    prev: rows[i - 1] ?? null,
    next: rows[i + 1] ?? null,
    position: i + 1,
    total: rows.length,
  };
}

/** How many orders share this email (customer card: "3 orders"). */
export async function countOrdersByEmail(
  db: Db,
  email: string,
): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)` })
    .from(shopOrders)
    .where(sql`lower(${shopOrders.email}) = ${email.trim().toLowerCase()}`)
    .all();
  return Number(row?.n ?? 0);
}
