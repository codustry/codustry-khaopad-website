/**
 * POST /api/v1/admin/connectors/{id}/activate — pairing handshake.
 * Only the key issued with the pairing code may call it. See
 * $lib/server/connectors/tonbab.ts.
 */
import { adminApi } from "$lib/server/admin-api/core";
import { activateConnector } from "$lib/server/connectors/tonbab";
import { background } from "$lib/server/background";
import type { RequestHandler } from "./$types";

export const POST: RequestHandler = (event) =>
  adminApi({ scope: "connectors:self", idempotent: false }, async (ctx) => ({
    body: await activateConnector(
      { env: ctx.env, content: ctx.content },
      event.params.id,
      ctx.key,
      ctx.rawBody ? ctx.json() : {},
      { background: (p) => background(ctx.platform, p) },
    ),
  }))(event);
