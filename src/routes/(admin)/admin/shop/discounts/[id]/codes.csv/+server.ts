/**
 * GET /admin/shop/discounts/[id]/codes.csv — every code of a promotion
 * with its limit, expiry, binding and uses. Admin only; private, never
 * cached. Cells are CSV-escaped and formula-neutralised.
 */
import { error, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { csvCell } from "$lib/server/shop/promotion-form";
import type { RequestHandler } from "./$types";

/** UTF-8 byte-order mark, so Excel reads Thai text correctly. */
const BOM = String.fromCharCode(0xfeff);

export const GET: RequestHandler = async ({ locals, platform, params }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) throw error(403, "Forbidden");
  const d1 = platform?.env?.DB;
  if (!d1) throw error(503, "Platform not ready");
  const promo = await d1
    .prepare(`SELECT id FROM shop_discount_codes WHERE id = ?1`)
    .bind(params.id)
    .first<{ id: string }>();
  if (!promo) throw error(404, "Not found");
  const rows =
    (
      await d1
        .prepare(
          `SELECT rc.code, rc.status, rc.max_uses, rc.expires_at, rc.customer_email,
                  rc.customer_phone, rc.external_ref, rc.batch_id, rc.created_at,
                  (SELECT COUNT(*) FROM shop_discount_redemptions r WHERE r.redeem_code_id = rc.id) AS uses
           FROM shop_discount_redeem_codes rc WHERE rc.discount_id = ?1
           ORDER BY rc.created_at, rc.id`,
        )
        .bind(promo.id)
        .all<Record<string, string | number | null>>()
    ).results ?? [];
  const header = [
    "code",
    "status",
    "uses",
    "max_uses",
    "expires_at",
    "customer_email",
    "customer_phone",
    "external_ref",
    "batch_id",
    "created_at",
  ];
  const lines = [
    header.join(","),
    ...rows.map((r) => header.map((h) => csvCell(r[h])).join(",")),
  ];
  return new Response(`${BOM}${lines.join("\r\n")}\r\n`, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
      "content-disposition": `attachment; filename="codes-${promo.id}.csv"`,
      "cache-control": "private, no-store",
    },
  });
};
