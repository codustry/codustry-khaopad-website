/**
 * Purge cached storefront pages when a product, its price or its stock
 * changes.
 *
 * Cookieless product and collection pages sit in the edge cache
 * (`caches.default`, see $lib/server/http/cache-policy.ts) for minutes,
 * so a price edit or a stock push used to show stale prices and stock
 * until the entry expired.
 *
 * How it works: every write in the shop service and inventory module calls
 * `markProductChanged` / `markVariantChanged`. Those record the change in a
 * per-request AsyncLocalStorage set opened by `productCachePurgeHook` for
 * write requests (POST/PUT/PATCH/DELETE: admin forms, the admin API, sync
 * pushes, checkout). When the request succeeds, the hook resolves the
 * changed products to their URLs and deletes those cache entries under
 * `waitUntil`. Outside such a request (tests, scheduled jobs) marking does
 * nothing.
 *
 * Only exact URLs can be deleted (the Cache API has no prefix purge), so
 * query-string variants such as `?variant=` expire on their own TTL.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { Handle } from "@sveltejs/kit";
import { SUPPORTED_LOCALES } from "$lib/i18n";

type Change = `product:${string}` | `variant:${string}` | `slug:${string}`;

const pending = new AsyncLocalStorage<Set<Change>>();

/** Most cache deletes per request: Cache API calls count as subrequests. */
export const MAX_PURGE_URLS = 40;

export function markProductChanged(productId: string): void {
  pending.getStore()?.add(`product:${productId}`);
}

export function markVariantChanged(variantId: string): void {
  pending.getStore()?.add(`variant:${variantId}`);
}

/** For deletes: the row (and its slug) is gone by the time we purge. */
export function markProductSlugChanged(slug: string): void {
  pending.getStore()?.add(`slug:${slug}`);
}

/** Run `fn` with change tracking; returns its result and what changed. */
export async function trackProductChanges<T>(
  fn: () => Promise<T>,
): Promise<{ result: T; changes: Set<Change> }> {
  const changes = new Set<Change>();
  const result = await pending.run(changes, fn);
  return { result, changes };
}

interface Db {
  prepare(sql: string): {
    bind(...v: unknown[]): { all<T>(): Promise<{ results: T[] }> };
  };
}

/** Storefront paths whose HTML shows the changed products. */
export async function pathsForChanges(
  db: Db,
  changes: Set<Change>,
): Promise<string[]> {
  if (changes.size === 0) return [];
  const productIds: string[] = [];
  const variantIds: string[] = [];
  const slugs = new Set<string>();
  for (const c of changes) {
    const [kind, value] = [
      c.slice(0, c.indexOf(":")),
      c.slice(c.indexOf(":") + 1),
    ];
    if (kind === "product") productIds.push(value);
    else if (kind === "variant") variantIds.push(value);
    else slugs.add(value);
  }
  const inList = (n: number) => Array(n).fill("?").join(",");
  const ids = new Set(productIds);
  if (variantIds.length) {
    const { results } = await db
      .prepare(
        `SELECT DISTINCT product_id AS id FROM shop_product_variants WHERE id IN (${inList(variantIds.length)})`,
      )
      .bind(...variantIds)
      .all<{ id: string }>();
    for (const r of results) ids.add(r.id);
  }
  const collectionSlugs = new Set<string>();
  if (ids.size) {
    const idList = [...ids];
    const { results } = await db
      .prepare(
        `SELECT slug FROM shop_products WHERE id IN (${inList(idList.length)})`,
      )
      .bind(...idList)
      .all<{ slug: string }>();
    for (const r of results) slugs.add(r.slug);
    // Manual collections holding the product, then smart ones (their
    // membership is rule-based, so any of them may list it).
    const cols = await db
      .prepare(
        `SELECT c.slug FROM shop_collections c
           JOIN shop_collection_products cp ON cp.collection_id = c.id
          WHERE cp.product_id IN (${inList(idList.length)})
         UNION
         SELECT slug FROM shop_collections WHERE kind = 'smart'`,
      )
      .bind(...idList)
      .all<{ slug: string }>();
    for (const r of cols.results) collectionSlugs.add(r.slug);
  }

  const paths: string[] = [];
  for (const l of SUPPORTED_LOCALES) {
    for (const s of slugs)
      paths.push(`/${l}/products/${encodeURIComponent(s)}`);
    paths.push(`/${l}/products`, `/${l}/collections`);
  }
  for (const s of collectionSlugs) {
    for (const l of SUPPORTED_LOCALES) {
      paths.push(`/${l}/collections/${encodeURIComponent(s)}`);
    }
  }
  return paths.slice(0, MAX_PURGE_URLS);
}

interface PurgeCache {
  delete(request: Request | string): Promise<boolean>;
}

export async function purgePaths(
  cache: PurgeCache,
  origin: string,
  paths: string[],
): Promise<number> {
  const results = await Promise.allSettled(
    paths.map((p) => cache.delete(new Request(origin + p))),
  );
  return results.filter((r) => r.status === "fulfilled" && r.value).length;
}

const WRITE_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

export const productCachePurgeHook: Handle = async ({ event, resolve }) => {
  if (!WRITE_METHODS.has(event.request.method)) return resolve(event);
  const { result: response, changes } = await trackProductChanges(async () =>
    resolve(event),
  );
  const cache = (
    event.platform as { caches?: { default?: PurgeCache } } | undefined
  )?.caches?.default;
  const db = event.platform?.env?.DB as Db | undefined;
  if (changes.size === 0 || !cache || !db || response.status >= 400) {
    return response;
  }
  const origin = event.url.origin;
  const work = pathsForChanges(db, changes)
    .then((paths) => purgePaths(cache, origin, paths))
    .catch((err) => console.error("[shop.cache-purge] failed", err));
  const ctx = event.platform?.context as
    { waitUntil?(p: Promise<unknown>): void } | undefined;
  if (ctx?.waitUntil) ctx.waitUntil(work);
  else await work;
  return response;
};
