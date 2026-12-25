/** POST /api/v1/admin/orders/{id}/payments — see $lib/server/admin-api/payments.ts. */
import { adminApi } from "$lib/server/admin-api/core";
import {
  parsePaymentBody,
  recordOrderPayment,
} from "$lib/server/admin-api/payments";
import { scopeAllows } from "$lib/api-scopes";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi({ scope: "payments:write" }, async (ctx) =>
    recordOrderPayment(
      {
        env: ctx.env,
        content: ctx.content,
        platform: ctx.platform,
        apiKey: ctx.key,
        request: event.request,
        url: event.url,
      },
      event.params.id,
      parsePaymentBody(ctx.json()),
      { includeCustomer: scopeAllows(ctx.key.scopes, "customers:read") },
    ),
  )(event);
