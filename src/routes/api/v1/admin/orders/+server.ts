/** GET /api/v1/admin/orders — see $lib/server/admin-api/orders.ts. */
import { adminApi } from "$lib/server/admin-api/core";
import { listOrders, parseOrderFilters } from "$lib/server/admin-api/orders";
import { parseListParams } from "$lib/server/admin-api/pagination";
import { scopeAllows } from "$lib/api-scopes";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = adminApi(
  { scope: "orders:read" },
  async (ctx) => ({
    body: await listOrders(
      ctx.db,
      parseListParams(ctx.url),
      parseOrderFilters(ctx.url),
      {
        includeCustomer: scopeAllows(ctx.key.scopes, "customers:read"),
      },
    ),
  }),
);
