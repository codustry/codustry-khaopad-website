import { dbErrorMessage } from "$lib/db-error";
/**
 * /admin/shop/discounts — discount code CRUD.
 *
 * Admin+ only. Lists all codes with active/inactive badges, redemption
 * counts. New-code form is inline (kind picker + value input + limits).
 *
 * v3.5 MVP: no per-code detail page — everything happens on this
 * single page. Detail page ships when discount analytics need their
 * own home in v3.6+.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { drizzle } from "drizzle-orm/d1";
import { count, eq } from "drizzle-orm";
import { createDiscount, listDiscounts } from "$plugins/shop/discount-service";
import {
  shopDiscountCodes,
  shopDiscountRedemptions,
} from "$plugins/shop/schema-discount";
import { parseBahtToSatang } from "$plugins/shop/money";
import { nanoid } from "nanoid";
import { upsertPromotion } from "$lib/server/admin-api/discounts";
import { AdminApiError } from "$lib/server/admin-api/errors";
import { buildPromotionBody } from "$lib/server/shop/promotion-form";
import {
  promotionTitle,
  promotionValue,
  wallClockToIso,
} from "$lib/server/shop/promotion-form";
import type { Actions, PageServerLoad } from "./$types";

export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins and super admins can access this area.");
  }
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  const codes = await listDiscounts(env.DB);
  // Redemption counts per code — one query for all.
  const db = drizzle(env.DB);
  const counts = await db
    .select({
      discountId: shopDiscountRedemptions.discountId,
      total: count(),
    })
    .from(shopDiscountRedemptions)
    .groupBy(shopDiscountRedemptions.discountId)
    .all();
  const countByDiscount = new Map(counts.map((c) => [c.discountId, c.total]));

  const locale = locals.locale ?? "en";
  const collections =
    (
      await env.DB.prepare(
        `SELECT c.slug, COALESCE(own.title, l.title, c.slug) AS title FROM shop_collections c
       LEFT JOIN shop_collection_localizations own ON own.collection_id = c.id AND own.locale = ?1
       LEFT JOIN shop_collection_localizations l ON l.collection_id = c.id AND l.locale = 'en'
       WHERE c.status = 'active' ORDER BY title`,
      )
        .bind(locale)
        .all<{ slug: string; title: string }>()
    ).results ?? [];

  return {
    collections,
    codes: codes.map((c) => {
      const v2 = c.engineVersion === 2 ? promotionValue(c.valueJson) : null;
      return {
        id: c.id,
        code: c.code,
        method: c.method,
        kind: c.kind,
        // Promotions v2 (engine_version 2): its own type and title, who
        // manages it, and whether it's paused on this site only.
        engineVersion: c.engineVersion,
        type: c.type,
        // Promotions carry per-locale titles; show the admin's own.
        title: promotionTitle(c.title, c.titleLocalizationsJson, locale),
        source: c.source,
        status: c.status,
        pausedLocally: Boolean(c.pausedLocally),
        codeSetKind: c.codeSetKind,
        // v2 keeps its value in value_json; surface a plain percent or
        // baht figure so the list can show it like a v1 code.
        valueSatang: v2 ? v2.satang : c.valueSatang,
        valuePercent: v2 ? v2.percent : c.valuePercent,
        maxRedemptions: c.maxRedemptions,
        maxPerCustomer: c.maxPerCustomer,
        minOrderSatang: c.minOrderSatang,
        startsAt: c.startsAt,
        endsAt: c.endsAt,
        active: c.active,
        description: c.description,
        redemptions: countByDiscount.get(c.id) ?? 0,
      };
    }),
  };
};

export const actions: Actions = {
  /**
   * Promotions v2: product discounts, buy X get Y, gifts, spend tiers and
   * personal-code sets. The form becomes a contract body and goes
   * through the same validation and writer as a promotion pushed by a
   * connector (source `admin`).
   */
  createPromotion: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const built = buildPromotionBody(await request.formData());
    if (!built.ok) return fail(400, { error: built.error });
    try {
      const res = await upsertPromotion(
        env.DB,
        { source: "admin" },
        `loc_${nanoid(12)}`,
        built.body,
      );
      const id = res.body.id as string;
      await logAudit(env.DB, locals.user.id, "discount.created", id, {
        type: built.body.type,
        method: built.body.method,
      });
      throw redirect(303, `/admin/shop/discounts/${id}?created=1`);
    } catch (err) {
      if (err instanceof AdminApiError) {
        const details = err.details as {
          errors?: string[];
          features?: { feature: string; sku?: string }[];
        } | null;
        const why =
          details?.errors?.join("; ") ??
          details?.features
            ?.map((f) => (f.sku ? `${f.feature} (${f.sku})` : f.feature))
            .join(", ") ??
          err.message;
        return fail(400, { error: why });
      }
      throw err;
    }
  },

  create: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin")) {
      return fail(403, { error: "Forbidden" });
    }
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });

    const fd = await request.formData();
    const code = String(fd.get("code") ?? "").trim();
    // D3: 'code' (typed at checkout) vs 'automatic' (applies to every
    // qualifying checkout; best-of arbitration in checkout/start).
    const method = String(fd.get("method") ?? "code") as "code" | "automatic";
    const kind = String(fd.get("kind") ?? "") as
      "fixed_satang" | "percent" | "free_shipping";
    const valueBaht = String(fd.get("value_baht") ?? "").trim();
    const valuePercent = Number(String(fd.get("value_percent") ?? "").trim());
    const maxRedemptions = Number(
      String(fd.get("max_redemptions") ?? "").trim(),
    );
    const maxPerCustomer = Number(
      String(fd.get("max_per_customer") ?? "").trim(),
    );
    const minOrderBaht = String(fd.get("min_order_baht") ?? "").trim();
    const description = String(fd.get("description") ?? "").trim() || null;
    const startsRaw = String(fd.get("starts_at") ?? "").trim();
    const endsRaw = String(fd.get("ends_at") ?? "").trim();
    const startsAt = startsRaw ? wallClockToIso(startsRaw) : null;
    const endsAt = endsRaw ? wallClockToIso(endsRaw) : null;
    if ((startsRaw && !startsAt) || (endsRaw && !endsAt)) {
      return fail(400, { error: "Enter a valid date and time" });
    }
    if (startsAt && endsAt && endsAt <= startsAt) {
      return fail(400, { error: "The end must be after the start" });
    }

    if (!["code", "automatic"].includes(method)) {
      return fail(400, { error: "Invalid discount method" });
    }
    // Automatic discounts have no customer-facing code — a sentinel is
    // generated by createDiscount (the column is NOT NULL + UNIQUE).
    if (method === "code" && !code) {
      return fail(400, { error: "Code is required" });
    }
    if (!["fixed_satang", "percent", "free_shipping"].includes(kind)) {
      return fail(400, { error: "Invalid discount kind" });
    }
    // The v3.5 free_shipping creation block is lifted: #158 (v3.13)
    // shipped server-priced shipping, so free-shipping discounts now
    // apply a real amount at checkout (discountIsFreeShipping path).
    let valueSatang: number | undefined;
    if (kind === "fixed_satang") {
      const parsed = parseBahtToSatang(valueBaht);
      if (parsed === null || parsed <= 0) {
        return fail(400, { error: "Enter a positive baht amount" });
      }
      valueSatang = parsed;
    }
    if (kind === "percent") {
      if (
        !Number.isFinite(valuePercent) ||
        valuePercent <= 0 ||
        valuePercent > 100
      ) {
        return fail(400, { error: "Percent must be between 0 and 100" });
      }
    }
    const minOrderSatang = minOrderBaht
      ? parseBahtToSatang(minOrderBaht)
      : null;
    if (minOrderBaht && minOrderSatang === null) {
      return fail(400, { error: "Minimum order must be a valid baht amount" });
    }

    try {
      const id = await createDiscount(env.DB, {
        code: method === "automatic" ? undefined : code,
        method,
        kind,
        valueSatang,
        valuePercent: kind === "percent" ? valuePercent : undefined,
        maxRedemptions:
          Number.isFinite(maxRedemptions) && maxRedemptions > 0
            ? maxRedemptions
            : null,
        maxPerCustomer:
          Number.isFinite(maxPerCustomer) && maxPerCustomer > 0
            ? maxPerCustomer
            : null,
        minOrderSatang,
        startsAt,
        endsAt,
        description,
        createdBy: locals.user.id,
      });
      await logAudit(env.DB, locals.user.id, "discount.created", id, {
        code,
        method,
      });
      // The page words the confirmation in the admin's language.
      return {
        success: true,
        created: method === "automatic" ? "" : code.toUpperCase(),
      };
    } catch (err) {
      return fail(400, {
        error: err instanceof Error ? dbErrorMessage(err) : "Failed to create",
      });
    }
  },

  toggle: async ({ request, locals, platform }) => {
    if (!locals.user) throw redirect(302, "/admin/login");
    if (!hasRole(locals.user, "admin"))
      return fail(403, { error: "Forbidden" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const id = String(fd.get("id") ?? "").trim();
    if (!id) return fail(400, { error: "Missing id" });
    const db = drizzle(env.DB);
    const existing = await db
      .select()
      .from(shopDiscountCodes)
      .where(eq(shopDiscountCodes.id, id))
      .limit(1)
      .get();
    if (!existing) return fail(404, { error: "Not found" });
    await db
      .update(shopDiscountCodes)
      .set({
        active: !existing.active,
        updatedAt: new Date().toISOString(),
      })
      .where(eq(shopDiscountCodes.id, id));
    await logAudit(env.DB, locals.user.id, "discount.updated", id, {
      change: `active → ${!existing.active}`,
    });
    return { success: true };
  },
};
