/**
 * GET /oauth/authorize — validates the request, then hands the user to
 * the admin consent screen (which reuses the normal admin login).
 *
 * Errors that make the redirect URI untrustworthy (unknown client, a
 * redirect_uri not registered for it) are shown here and NEVER
 * redirected, so this endpoint cannot be used as an open redirector.
 */
import type { RequestHandler } from "./$types";
import { OAuthStore } from "$lib/server/mcp/oauth";
import { resourceUrl } from "$lib/server/mcp/http";

function page(status: number, message: string): Response {
  const safe = message.replace(/[<>&"]/g, (c) => `&#${c.charCodeAt(0)};`);
  return new Response(
    `<!doctype html><meta charset="utf-8"><title>Authorization error</title><body style="font-family:system-ui;max-width:32rem;margin:3rem auto;padding:0 1rem"><h1>Cannot connect</h1><p>${safe}</p></body>`,
    {
      status,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
      },
    },
  );
}

export const GET: RequestHandler = async ({ url, platform }) => {
  const env = platform?.env;
  if (!env?.DB) return page(503, "The site is not ready.");
  const q = url.searchParams;
  const clientId = q.get("client_id") ?? "";
  const redirectUri = q.get("redirect_uri") ?? "";
  const store = new OAuthStore(env.DB);
  const client = clientId ? await store.getClient(clientId) : null;
  if (!client)
    return page(
      400,
      "Unknown application (client_id). Remove the connector and add it again.",
    );
  if (!store.redirectUris(client).includes(redirectUri)) {
    return page(
      400,
      "This redirect address is not registered for the application.",
    );
  }
  const back = (error: string, description: string) => {
    const u = new URL(redirectUri);
    u.searchParams.set("error", error);
    u.searchParams.set("error_description", description);
    const state = q.get("state");
    if (state) u.searchParams.set("state", state);
    return new Response(null, {
      status: 302,
      headers: { location: u.toString(), "cache-control": "no-store" },
    });
  };
  if (q.get("response_type") !== "code")
    return back("unsupported_response_type", "response_type must be code");
  const challenge = q.get("code_challenge") ?? "";
  if (
    !/^[A-Za-z0-9\-_]{43,128}$/.test(challenge) ||
    q.get("code_challenge_method") !== "S256"
  ) {
    return back(
      "invalid_request",
      "PKCE with code_challenge_method=S256 is required",
    );
  }
  const resource = q.get("resource");
  if (resource && resource.replace(/\/$/, "") !== resourceUrl(url)) {
    return back("invalid_target", "unknown resource");
  }
  // Everything checked: continue on the admin consent screen, same params.
  return new Response(null, {
    status: 302,
    headers: {
      location: `/admin/oauth/authorize?${q.toString()}`,
      "cache-control": "no-store",
    },
  });
};
