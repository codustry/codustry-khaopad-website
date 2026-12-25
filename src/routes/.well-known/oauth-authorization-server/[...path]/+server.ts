/** RFC 8414 authorization-server metadata (also at the /mcp-suffixed path). */
import type { RequestHandler } from "./$types";
import {
  authorizationServerMetadata,
  json,
  preflight,
} from "$lib/server/mcp/http";

export const GET: RequestHandler = ({ url, params }) => {
  if (params.path && params.path !== "mcp")
    return json({ error: "not_found" }, 404);
  return json(authorizationServerMetadata(url));
};

export const OPTIONS: RequestHandler = () => preflight();
