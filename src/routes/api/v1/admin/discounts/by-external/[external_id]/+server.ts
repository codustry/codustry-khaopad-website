/**
 * /api/v1/admin/discounts/by-external/{external_id}
 *
 * GET: this key's promotion with that external id.
 * PUT: create or update it (applied only for a newer `version`).
 * See $lib/server/admin-api/discounts.ts and contracts/connectors/promotions.md.
 */
import { adminApi } from "$lib/server/admin-api/core";
import {
  getDiscountByExternal,
  upsertPromotion,
} from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "discounts:read" }, async (ctx) => ({
    body: await getDiscountByExternal(
      ctx.db,
      ctx.key,
      decodeURIComponent(event.params.external_id),
    ),
  }))(event);

export const PUT: RequestHandler = (event) =>
  adminApi({ scope: "discounts:write" }, async (ctx) =>
    upsertPromotion(
      ctx.db,
      ctx.key,
      decodeURIComponent(event.params.external_id),
      ctx.json(),
    ),
  )(event);
