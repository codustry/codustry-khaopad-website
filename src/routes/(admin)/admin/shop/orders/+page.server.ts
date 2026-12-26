/**
 * /admin/shop/orders — admin order index (IndexTable v2).
 *
 * Admin+ only. Status tabs (All / Unfulfilled / Unpaid / Open / Closed),
 * search, Payment / Fulfilment / Date filter chips, column sort, paging
 * with counts and the user's saved views. Every filter lives in the
 * query string; `$lib/server/shop/admin-orders` parses it.
 */
import { error, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { parsePage } from "$lib/pagination";
import { listSavedViews } from "$lib/server/admin/saved-views";
import {
  ORDER_PAGE_SIZE,
  ORDER_SORT_CAP,
  countOrderViews,
  countOrders,
  listOrderRows,
  parseOrderListQuery,
  type OrderListRow,
} from "$lib/server/shop/admin-orders";
import {
  byNumber,
  byString,
  parseSort,
  sortRows,
} from "$lib/server/admin/sort";
import type { PageServerLoad } from "./$types";

// No bulk actions here, deliberately (#160 C5): mark-fulfilled now
// requires a per-order tracking number (C1), so there is no honest
// bulk write to offer. The selection bar offers a client-side CSV of
// the selected rows only, which writes nothing.

/** Sortable columns. `sort` never reaches SQL — comparator map only. */
const SORTABLE = ["placed", "total", "order"] as const;

const COMPARATORS = {
  // ISO strings compare lexically in date order.
  placed: byString<OrderListRow>((o) => o.createdAt),
  total: byNumber<OrderListRow>((o) => o.totalSatang),
  order: byString<OrderListRow>((o) => o.orderNumber),
};

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins and super admins can access this area.");
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const db = drizzle(env.DB);

  const query = parseOrderListQuery(url.searchParams);
  const page = parsePage(url.searchParams.get("page"));
  const { sort, dir } = parseSort(url, SORTABLE);

  const [total, counts, savedViews] = await Promise.all([
    countOrders(db, query),
    countOrderViews(db),
    listSavedViews(env.DB, locals.user.id, "orders"),
  ]);

  let orders: OrderListRow[];
  if (sort) {
    // In-memory sort over the matching rows (capped), then page — see
    // $lib/server/admin/sort. The default order pages in SQL instead.
    const all = await listOrderRows(db, query, {
      limit: ORDER_SORT_CAP,
      offset: 0,
    });
    orders = sortRows(all, COMPARATORS, sort, dir).slice(
      (page - 1) * ORDER_PAGE_SIZE,
      page * ORDER_PAGE_SIZE,
    );
  } else {
    orders = await listOrderRows(db, query, {
      limit: ORDER_PAGE_SIZE,
      offset: (page - 1) * ORDER_PAGE_SIZE,
    });
  }

  return {
    orders,
    total: sort ? Math.min(total, ORDER_SORT_CAP) : total,
    page,
    pageSize: ORDER_PAGE_SIZE,
    counts,
    savedViews,
    sort,
    dir,
  };
};
