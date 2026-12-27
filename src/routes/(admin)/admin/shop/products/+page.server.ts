/**
 * /admin/shop/products — product index (IndexTable v2).
 *
 * Editor+ can view/list/edit; only admins can delete or archive.
 * Status tabs (All / Active / Draft / Archived), search (titles in every
 * locale, slug, vendor, SKU), Status / Collection / Stock / Language /
 * Vendor / Type filter chips, column sort, paging and the user's saved
 * views. Every filter lives in the query string;
 * `$lib/server/shop/admin-products` parses it and builds the rows.
 */
import { background } from "$lib/server/background";
import { getActiveConnectorByKind } from "$lib/server/connectors/service";
import { productSyncEnabled } from "$lib/server/connectors/product-sync/engine";
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { ShopService } from "$plugins/shop/service";
import { dispatchEvent } from "$lib/server/webhooks";
import {
  byNumber,
  byString,
  parseSort,
  sortRows,
} from "$lib/server/admin/sort";
import { parsePage } from "$lib/pagination";
import { listSavedViews } from "$lib/server/admin/saved-views";
import { BULK_MAX_IDS, chunk, parseBulkIds } from "$lib/server/admin/bulk";
import {
  PRODUCT_PAGE_SIZE,
  addProductsToCollection,
  distinctValues,
  filterProductRows,
  listCollectionOptions,
  loadProductIndex,
  parseProductListQuery,
  productViewCounts,
  type ProductListRow,
} from "$lib/server/shop/admin-products";
import type { Actions, PageServerLoad } from "./$types";

/** Sortable columns. `sort` never reaches SQL — comparator map only. */
const SORTABLE = ["title", "status", "price", "inventory", "updated"] as const;

const COMPARATORS = {
  title: byString<ProductListRow>((p) => p.title),
  status: byString<ProductListRow>((p) => p.status),
  price: byNumber<ProductListRow>((p) => p.priceFromSatang),
  // Untracked products sort after every tracked count.
  inventory: byNumber<ProductListRow>((p) => (p.tracked ? p.available : null)),
  updated: byString<ProductListRow>((p) => p.updatedAt),
};

const BULK_OPS = [
  "activate",
  "draft",
  "archive",
  "delete",
  "add_to_collection",
] as const;
type BulkOp = (typeof BULK_OPS)[number];

export const load: PageServerLoad = async ({ locals, platform, url }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "editor")) {
    throw error(
      403,
      "Only editors, admins and super admins can access this area.",
    );
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const db = drizzle(env.DB);

  const query = parseProductListQuery(url.searchParams);
  const page = parsePage(url.searchParams.get("page"));
  const { sort, dir } = parseSort(url, SORTABLE);

  const [all, collections, savedViews] = await Promise.all([
    loadProductIndex(db, locals.locale ?? "en"),
    listCollectionOptions(db, locals.locale ?? "en"),
    listSavedViews(env.DB, locals.user.id, "products"),
  ]);

  // Default order is newest edit first (the index load order).
  const matching = sortRows(
    filterProductRows(all, query),
    COMPARATORS,
    sort,
    dir,
  );
  const rows = matching
    .slice((page - 1) * PRODUCT_PAGE_SIZE, page * PRODUCT_PAGE_SIZE)
    // The search haystack stays on the server.
    .map(({ search: _search, ...row }) => row);

  // "Import from Tonbab" shows only while product sync is on.
  const tonbab = await getActiveConnectorByKind(env.DB, "tonbab").catch(
    () => null,
  );
  return {
    tonbabImport: productSyncEnabled(tonbab),
    products: rows,
    total: matching.length,
    page,
    pageSize: PRODUCT_PAGE_SIZE,
    counts: productViewCounts(all),
    collections,
    vendors: distinctValues(all, "vendor"),
    productTypes: distinctValues(all, "productType"),
    savedViews,
    sort,
    dir,
  };
};

export const actions: Actions = {
  archive: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "");
    if (!id) return fail(400, { error: "Missing id" });
    const svc = new ShopService(env.DB);
    await svc.updateProductStatus(id, "archived");
    await logAudit(env.DB, locals.user.id, "product.updated", id, {
      change: "archived",
    });
    // #113: fire the registered product.updated event on the write path.
    background(
      platform,
      dispatchEvent(locals.content, {
        event: "product.updated",
        payload: { id, change: "status", status: "archived" },
      }),
    );
    return { success: true };
  },
  delete: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "");
    if (!id) return fail(400, { error: "Missing id" });
    const svc = new ShopService(env.DB);
    await svc.deleteProduct(id);
    await logAudit(env.DB, locals.user.id, "product.deleted", id, {});
    return { success: true };
  },

  /**
   * Bulk status/delete over the checkbox selection (#160 C5).
   *
   * One action, `op` + repeated `ids` fields. Loops the existing
   * single-item service methods in bounded chunks — D1 has no
   * cross-statement transaction, so each id lands independently.
   *
   * Roles mirror the single-item actions: status flips and adding to a
   * collection are editor+ (product editing is editor+), archive/delete
   * are admin-only.
   * Delete additionally requires `confirmCount` == ids.length, set by
   * the typed-confirm prompt client-side and re-checked here so a
   * hand-rolled POST gets no weaker guarantee.
   */
  bulk: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });

    const fd = await request.formData();
    const op = String(fd.get("op") ?? "") as BulkOp;
    if (!BULK_OPS.includes(op)) return fail(400, { error: "Unknown bulk op" });

    const needsAdmin = op === "archive" || op === "delete";
    if (!hasRole(locals.user, needsAdmin ? "admin" : "editor")) {
      return fail(403, { error: "Forbidden" });
    }

    const ids = parseBulkIds(fd);
    if (ids.length === 0) return fail(400, { error: "No products selected" });
    if (ids.length > BULK_MAX_IDS) {
      return fail(400, {
        error: `At most ${BULK_MAX_IDS} products per bulk action`,
      });
    }

    if (op === "delete") {
      const confirmCount = Number(fd.get("confirmCount"));
      if (confirmCount !== ids.length) {
        return fail(400, { error: "Confirmation count mismatch" });
      }
    }

    if (op === "add_to_collection") {
      const collectionId = String(fd.get("collectionId") ?? "");
      const added = await addProductsToCollection(
        drizzle(env.DB),
        collectionId,
        ids,
      );
      if (added === null) {
        return fail(400, { error: "Choose a manual collection" });
      }
      await logAudit(
        env.DB,
        locals.user.id,
        "shop.collection.update",
        collectionId,
        { bulk: op, count: added, ids },
      );
      return { success: true, added };
    }

    const svc = new ShopService(env.DB);
    const status =
      op === "activate" ? "active" : op === "draft" ? "draft" : "archived";

    for (const group of chunk(ids)) {
      await Promise.all(
        group.map(async (id) => {
          if (op === "delete") {
            await svc.deleteProduct(id);
          } else {
            await svc.updateProductStatus(id, status);
            // #113: product.updated fires per id, same as the single
            // archive action.
            background(
              platform,
              dispatchEvent(locals.content, {
                event: "product.updated",
                payload: { id, change: "status", status },
              }),
            );
          }
        }),
      );
    }

    // One audit row per bulk request — per-id rows would drown the
    // activity feed; the full id list lives in the metadata.
    await logAudit(
      env.DB,
      locals.user.id,
      op === "delete" ? "product.deleted" : "product.updated",
      ids[0],
      { bulk: op, count: ids.length, ids },
    );
    return { success: true };
  },
};
