/**
 * RFC 9728 protected-resource metadata for /mcp. Served at both
 * /.well-known/oauth-protected-resource and the path-suffixed form
 * /.well-known/oauth-protected-resource/mcp that clients derive from the
 * resource URL.
 */
import type { RequestHandler } from "./$types";
import {
  json,
  preflight,
  protectedResourceMetadata,
} from "$lib/server/mcp/http";

export const GET: RequestHandler = ({ url, params }) => {
  if (params.path && params.path !== "mcp")
    return json({ error: "not_found" }, 404);
  return json(protectedResourceMetadata(url));
};

export const OPTIONS: RequestHandler = () => preflight();
