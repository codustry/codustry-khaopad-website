/** POST /api/v1/admin/connectors/{id}/deactivate — the remote side turned the connection off. */
import { adminApi } from "$lib/server/admin-api/core";
import { deactivateConnector } from "$lib/server/connectors/tonbab";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi({ scope: "connectors:self", idempotent: false }, async (ctx) => ({
    body: await deactivateConnector(ctx.db, event.params.id, ctx.key),
  }))(event);
