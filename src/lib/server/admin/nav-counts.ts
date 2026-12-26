/**
 * Count badges for the admin sidebar: pending comments, pending reviews
 * and orders that need staff: paid and waiting to be fulfilled, or
 * owing the customer a refund.
 *
 * Read on every admin navigation (the layout load), so it is built to
 * cost close to nothing and never to block the page:
 *
 * - one D1 `batch()` round trip for all counts;
 * - cached per isolate for 30 s (counts are site-wide, not per user,
 *   and a badge that is half a minute stale is fine);
 * - raced against a short timeout, and any error (a table missing on a
 *   site that never ran the shop migrations, D1 unavailable) yields no
 *   badges rather than a failed page.
 *
 * The result is keyed by nav href and filtered by role before it leaves
 * the server, so an editor's page data never carries the order count.
 */
import { hasRole } from "$lib/server/auth/permissions";
import type { AuthUser } from "$lib/server/auth/types";

export type NavCounts = Record<string, number>;

const CACHE_TTL_MS = 30_000;
const TIMEOUT_MS = 250;

type Raw = { comments: number; reviews: number; orders: number };

let cache: { at: number; shop: boolean; value: Raw } | null = null;

/** Test hook: forget the cached counts. */
export function resetNavCountCache(): void {
  cache = null;
}

async function queryCounts(db: D1Database, shop: boolean): Promise<Raw> {
  const statements = [
    db.prepare("SELECT COUNT(*) AS n FROM comments WHERE status = 'pending'"),
  ];
  if (shop) {
    statements.push(
      db.prepare(
        "SELECT COUNT(*) AS n FROM product_reviews WHERE status = 'pending'",
      ),
      // Shopify's "to fulfil": money collected, nothing shipped yet.
      // Pending (unpaid) orders are not work for the warehouse.
      // Plus orders that owe the customer money back (an unresolved
      // `unapplied` payment, 0059): usually cancelled orders nobody
      // would otherwise open. Each order counts once.
      db.prepare(
        "SELECT COUNT(*) AS n FROM shop_orders o WHERE (o.financial_status = 'paid' AND o.fulfillment_status = 'unfulfilled') OR EXISTS (SELECT 1 FROM shop_payment_transactions pt WHERE pt.order_id = o.id AND pt.status = 'unapplied' AND pt.resolved_at IS NULL)",
      ),
    );
  }
  const results = await db.batch<{ n: number }>(statements);
  const n = (i: number) => Number(results[i]?.results?.[0]?.n ?? 0) || 0;
  return { comments: n(0), reviews: shop ? n(1) : 0, orders: shop ? n(2) : 0 };
}

async function rawCounts(
  db: D1Database,
  shop: boolean,
  now: number,
): Promise<Raw | null> {
  if (cache && cache.shop === shop && now - cache.at < CACHE_TTL_MS) {
    return cache.value;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), TIMEOUT_MS);
  });
  try {
    const value = await Promise.race([queryCounts(db, shop), timeout]);
    if (value) cache = { at: now, shop, value };
    return value;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function loadNavCounts(
  db: D1Database | undefined,
  user: AuthUser | null,
  options: { shop: boolean; now?: number },
): Promise<NavCounts> {
  if (!db || !user) return {};
  const raw = await rawCounts(db, options.shop, options.now ?? Date.now());
  if (!raw) return {};
  const out: NavCounts = {};
  if (hasRole(user, "editor")) {
    if (raw.comments > 0) out["/admin/comments"] = raw.comments;
    if (options.shop && raw.reviews > 0) out["/admin/reviews"] = raw.reviews;
  }
  if (hasRole(user, "admin") && options.shop && raw.orders > 0) {
    out["/admin/shop/orders"] = raw.orders;
  }
  return out;
}
