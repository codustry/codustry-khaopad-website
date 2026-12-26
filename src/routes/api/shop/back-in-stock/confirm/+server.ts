/**
 * GET /api/shop/back-in-stock/confirm?token=… — double-opt-in link from
 * the confirmation mail. Marks the signup confirmed (idempotent) and
 * sends the visitor back to the product page.
 */
import { error, redirect } from "@sveltejs/kit";
import { confirmBackInStock } from "$plugins/shop/back-in-stock";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ url, platform }) => {
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const token = url.searchParams.get("token")?.trim() ?? "";
  const target = token ? await confirmBackInStock(env.DB, token) : null;
  if (!target) throw error(404, "This link is invalid or has expired");
  const path = target.slug
    ? `/${target.locale}/products/${target.slug}`
    : `/${target.locale}`;
  throw redirect(303, `${path}?bis=confirmed`);
};
