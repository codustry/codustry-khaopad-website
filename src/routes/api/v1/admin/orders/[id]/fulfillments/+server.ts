/** POST /api/v1/admin/orders/{id}/fulfillments — see $lib/server/admin-api/fulfillments.ts. */
import { adminApi } from "$lib/server/admin-api/core";
import {
  fulfilOrder,
  parseFulfilBody,
} from "$lib/server/admin-api/fulfillments";
import { scopeAllows } from "$lib/api-scopes";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi({ scope: "fulfillments:write" }, async (ctx) =>
    fulfilOrder(
      {
        env: ctx.env,
        content: ctx.content,
        platform: ctx.platform,
        apiKey: ctx.key,
      },
      event.params.id,
      parseFulfilBody(ctx.json()),
      { includeCustomer: scopeAllows(ctx.key.scopes, "customers:read") },
    ),
  )(event);
