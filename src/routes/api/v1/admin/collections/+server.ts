/** GET /api/v1/admin/collections — collections a promotion can target. */
import { adminApi } from "$lib/server/admin-api/core";
import { listCollections } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "products:read" }, async (ctx) => ({
    body: await listCollections(ctx.db, ctx.url),
  }))(event);
