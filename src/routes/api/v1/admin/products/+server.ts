/** GET /api/v1/admin/products — see $lib/server/admin-api/catalog.ts. */
import { adminApi } from "$lib/server/admin-api/core";
import { listProducts } from "$lib/server/admin-api/catalog";
import { parseListParams } from "$lib/server/admin-api/pagination";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = adminApi(
  { scope: "products:read" },
  async (ctx) => ({
    body: await listProducts(ctx.db, parseListParams(ctx.url), {
      status: ctx.url.searchParams.get("status"),
      sku: ctx.url.searchParams.get("sku"),
    }),
  }),
);
