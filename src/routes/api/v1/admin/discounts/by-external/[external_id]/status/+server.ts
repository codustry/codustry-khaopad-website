/** POST /api/v1/admin/discounts/by-external/{external_id}/status — active | paused | archived. */
import { adminApi } from "$lib/server/admin-api/core";
import { setPromotionStatus } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi({ scope: "discounts:write" }, async (ctx) => ({
    body: await setPromotionStatus(
      ctx.db,
      ctx.key,
      decodeURIComponent(event.params.external_id),
      ctx.json(),
    ),
  }))(event);
