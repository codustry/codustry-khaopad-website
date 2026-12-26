/** GET /api/v1/admin/discount-redemptions — the redemption feed (updated_since). */
import { adminApi } from "$lib/server/admin-api/core";
import { listRedemptions } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "discounts:read" }, async (ctx) => ({
    body: await listRedemptions(ctx.db, ctx.url, ctx.key),
  }))(event);
