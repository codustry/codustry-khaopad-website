/** GET /api/v1/admin/products/{id_or_handle} — see $lib/server/admin-api/catalog.ts. */
import { adminApi, AdminApiError } from "$lib/server/admin-api/core";
import { getProduct } from "$lib/server/admin-api/catalog";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "products:read" }, async (ctx) => {
    const body = await getProduct(ctx.db, event.params.id);
    if (!body)
      throw new AdminApiError(
        404,
        "not_found",
        `Product ${event.params.id} not found.`,
      );
    return { body };
  })(event);
