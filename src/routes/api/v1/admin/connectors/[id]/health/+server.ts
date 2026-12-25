/** GET /api/v1/admin/connectors/{id}/health — status for the remote side's own screen. */
import { adminApi } from "$lib/server/admin-api/core";
import { connectorHealthReport } from "$lib/server/connectors/tonbab";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = (event) =>
  adminApi({ scope: "connectors:self" }, async (ctx) => ({
    body: await connectorHealthReport(ctx.db, event.params.id, ctx.key),
  }))(event);
