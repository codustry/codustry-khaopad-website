/**
 * GET /api/v1/admin/inventory — stock per SKU.
 * PUT /api/v1/admin/inventory — bulk set on-hand (≤ 100 items).
 * Logic: $lib/server/admin-api/catalog.ts and stock.ts.
 */
import { adminApi } from "$lib/server/admin-api/core";
import { listInventory } from "$lib/server/admin-api/catalog";
import { applyStockBulk } from "$lib/server/admin-api/stock";
import { parseListParams } from "$lib/server/admin-api/pagination";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = adminApi(
  { scope: "inventory:read" },
  async (ctx) => {
    const raw = ctx.url.searchParams.get("sku");
    const skus = raw
      ? raw
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : null;
    return {
      body: await listInventory(ctx.db, parseListParams(ctx.url), { skus }),
    };
  },
);

export const PUT: RequestHandler = adminApi(
  { scope: "inventory:write" },
  async (ctx) => ({
    body: {
      results: await applyStockBulk(
        {
          env: ctx.env,
          content: ctx.content,
          platform: ctx.platform,
          apiKey: ctx.key,
        },
        ctx.json(),
      ),
    },
  }),
);
