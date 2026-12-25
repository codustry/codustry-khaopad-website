/** GET /api/v1/admin/orders/{id_or_number} — see $lib/server/admin-api/orders.ts. */
import { adminApi, AdminApiError } from "$lib/server/admin-api/core";
import { getOrderRow, serializeOrders } from "$lib/server/admin-api/orders";
import { scopeAllows } from "$lib/api-scopes";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "orders:read" }, async (ctx) => {
    const row = await getOrderRow(ctx.db, event.params.id);
    if (!row)
      throw new AdminApiError(
        404,
        "not_found",
        `Order ${event.params.id} not found.`,
      );
    const [body] = await serializeOrders(ctx.db, [row], {
      includeCustomer: scopeAllows(ctx.key.scopes, "customers:read"),
    });
    return { body };
  })(event);
