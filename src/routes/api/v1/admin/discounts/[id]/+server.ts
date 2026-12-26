/** GET /api/v1/admin/discounts/{id} — one promotion, with counts. */
import { adminApi } from "$lib/server/admin-api/core";
import { getDiscount } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "discounts:read" }, async (ctx) => ({
    body: await getDiscount(ctx.db, event.params.id),
  }))(event);
