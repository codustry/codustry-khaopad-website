/**
 * GET /api/shop/back-in-stock/unsubscribe?token=… — unsubscribe link for
 * restock mail (in the mail body and its `List-Unsubscribe` header).
 * Deletes the signup, then redirects to the site with `?bis=unsubscribed`.
 *
 * No confirmation step on purpose — unsubscribing must take one action.
 * The token is the row's random capability; an unknown or already-used
 * token changes nothing.
 *
 * There is no RFC 8058 one-click POST: SvelteKit's CSRF origin check
 * rejects cross-site form POSTs, and mail providers send those without
 * an Origin header. Clients fall back to opening this URL.
 */
import { error, redirect } from "@sveltejs/kit";
import { unsubscribeBackInStock } from "$plugins/shop/back-in-stock";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const GET: RequestHandler = async ({ locals, url, platform }) => {
  await requireShopEnabled(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const token = url.searchParams.get("token")?.trim() ?? "";
  if (!token) throw error(400, "Missing token");
  const target = await unsubscribeBackInStock(env.DB, token);
  throw redirect(303, `/${target?.locale ?? "en"}?bis=unsubscribed`);
};
