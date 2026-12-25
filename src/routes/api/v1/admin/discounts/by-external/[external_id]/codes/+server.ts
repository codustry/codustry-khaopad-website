/** POST /api/v1/admin/discounts/by-external/{external_id}/codes — add up to 500 codes. */
import { adminApi } from "$lib/server/admin-api/core";
import { addCodes } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi(
    { scope: "discounts:write", maxBodyBytes: 512 * 1024 },
    async (ctx) => ({
      body: await addCodes(
        ctx.db,
        ctx.key,
        decodeURIComponent(event.params.external_id),
        ctx.json(),
      ),
    }),
  )(event);
