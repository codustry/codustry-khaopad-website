/**
 * /admin/shop/discounts/[id]/edit — change a simple (v1) code after it
 * was created: value, start and end, limits, note, on/off. Before this
 * page a v1 code could only be switched on or off, so a wrong end date
 * or value meant deleting nothing and creating a second code.
 *
 * The code, method and kind are fixed: carts and redemptions refer to
 * them. Promotions (v2) are edited on /admin/shop/discounts/[id].
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { shopDiscountCodes } from "$plugins/shop/schema-discount";
import {
  parseSimpleCodeEdit,
  simpleCodeChanged,
  type SimpleCodeKind,
} from "$lib/server/shop/discount-edit";
import { isoToWallClock } from "$lib/server/shop/promotion-form";
import type { Actions, PageServerLoad } from "./$types";

function guard(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin"))
    throw error(403, "Only admins and super admins can access this area.");
  return locals.user;
}

async function loadV1(d1: D1Database, id: string) {
  const row = await drizzle(d1)
    .select()
    .from(shopDiscountCodes)
    .where(eq(shopDiscountCodes.id, id))
    .limit(1)
    .get();
  return row && row.engineVersion !== 2 ? row : null;
}

export const load: PageServerLoad = async ({ locals, platform, params }) => {
  guard(locals);
  const d1 = platform?.env?.DB;
  if (!d1) throw error(503, "Platform not ready");
  const row = await loadV1(d1, params.id);
  if (!row) throw error(404, "Not found");
  return {
    code: {
      id: row.id,
      code: row.method === "automatic" ? null : row.code,
      method: row.method,
      kind: row.kind as SimpleCodeKind,
      active: row.active,
      valuePercent: row.valuePercent,
      valueBaht:
        row.valueSatang != null ? (row.valueSatang / 100).toFixed(2) : "",
      startsAt: isoToWallClock(row.startsAt),
      endsAt: isoToWallClock(row.endsAt),
      maxRedemptions: row.maxRedemptions,
      maxPerCustomer: row.maxPerCustomer,
      minOrderBaht:
        row.minOrderSatang != null ? (row.minOrderSatang / 100).toFixed(2) : "",
      description: row.description ?? "",
    },
  };
};

export const actions: Actions = {
  save: async ({ request, locals, platform, params }) => {
    const user = guard(locals);
    const d1 = platform?.env?.DB;
    if (!d1) return fail(503, { error: "platform" as const });
    const row = await loadV1(d1, params.id);
    if (!row) return fail(404, { error: "not_found" as const });
    const fd = await request.formData();
    const parsed = parseSimpleCodeEdit(fd, row.kind as SimpleCodeKind, row);
    if (!parsed.ok) return fail(400, { error: parsed.error });
    const active = fd.get("active") === "on";
    // Nothing changed: write nothing, so the row stays exactly as stored.
    if (!simpleCodeChanged(row, parsed.patch, active)) return { success: true };
    await drizzle(d1)
      .update(shopDiscountCodes)
      .set({
        ...parsed.patch,
        active,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(shopDiscountCodes.id, row.id));
    await logAudit(d1, user.id, "discount.updated", row.id, {
      change: "edited",
    });
    return { success: true };
  },
};
