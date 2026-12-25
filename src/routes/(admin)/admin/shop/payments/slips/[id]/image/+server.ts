/**
 * GET /admin/shop/payments/slips/{id}/image — one transfer slip, admin
 * only. Slips show the payer's name and bank details (PDPA), so the
 * object is streamed from private storage with `no-store`, never cached
 * by a CDN or the browser, and never given a public URL.
 */
import { error, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { hasRole } from "$lib/server/auth/permissions";
import { requirePluginEnabled } from "$lib/server/plugins/enabled";
import { shopSlipChecks } from "$plugins/shop/schema-cart";
import { readSlipImage } from "$plugins/shop/slip-service.server";
import type { RequestHandler } from "./$types";

export const GET: RequestHandler = async ({ locals, platform, params }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) throw error(403, "Forbidden");
  // Endpoints don't run layout loads: repeat the shop gate (#193).
  await requirePluginEnabled(locals.content, "shop");
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  const check = await drizzle(env.DB)
    .select({
      slipR2Key: shopSlipChecks.slipR2Key,
      slipMime: shopSlipChecks.slipMime,
    })
    .from(shopSlipChecks)
    .where(eq(shopSlipChecks.id, params.id))
    .get();
  if (!check?.slipR2Key) throw error(404, "Not found");
  const object = await readSlipImage(env, check);
  if (!object) throw error(404, "Not found");

  return new Response(object.body, {
    headers: {
      // Only the three sniffed image types are ever stored.
      "Content-Type": check.slipMime ?? "application/octet-stream",
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      "Content-Disposition": "inline",
      "Referrer-Policy": "no-referrer",
    },
  });
};
