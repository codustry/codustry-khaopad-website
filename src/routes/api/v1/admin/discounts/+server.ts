/** GET /api/v1/admin/discounts — promotions (contracts/connectors/promotions.md §3). */
import { adminApi } from "$lib/server/admin-api/core";
import { listDiscounts } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "discounts:read" }, async (ctx) => ({
    body: await listDiscounts(ctx.db, ctx.url),
  }))(event);
