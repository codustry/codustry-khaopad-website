/** PUT /api/v1/admin/inventory/{sku} — set on-hand. See $lib/server/admin-api/stock.ts. */
import { adminApi } from "$lib/server/admin-api/core";
import { applyStock } from "$lib/server/admin-api/stock";
import type { RequestHandler } from "./$types";

export const PUT: RequestHandler = (event) =>
  adminApi({ scope: "inventory:write" }, async (ctx) => ({
    body: await applyStock(
      {
        env: ctx.env,
        content: ctx.content,
        platform: ctx.platform,
        apiKey: ctx.key,
      },
      decodeURIComponent(event.params.sku),
      ctx.json(),
    ),
  }))(event);
