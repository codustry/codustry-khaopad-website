/** GET /api/v1/admin/discounts/{id}/usage — use counts and code states. */
import { adminApi } from "$lib/server/admin-api/core";
import { discountUsage } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "discounts:read" }, async (ctx) => ({
    body: await discountUsage(ctx.db, event.params.id),
  }))(event);
