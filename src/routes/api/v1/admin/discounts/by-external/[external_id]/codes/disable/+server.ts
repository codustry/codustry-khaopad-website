/** POST /api/v1/admin/discounts/by-external/{external_id}/codes/disable — burn codes. */
import { adminApi } from "$lib/server/admin-api/core";
import { disableCodes } from "$lib/server/admin-api/discounts";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi(
    { scope: "discounts:write", maxBodyBytes: 512 * 1024 },
    async (ctx) => ({
      body: await disableCodes(
        ctx.db,
        ctx.key,
        decodeURIComponent(event.params.external_id),
        ctx.json(),
      ),
    }),
  )(event);
