/**
 * /admin/shop/discounts/[id] — one promotion (v2): what it does, how
 * often it's used, and its codes.
 *
 * - Personal codes: generate a batch (optionally one per email, bound to
 *   it) and download them all as CSV.
 * - A promotion a connector manages (Tonbab) is read-only here, apart
 *   from "Pause on this site" (paused_locally), which the connector
 *   sees as `paused_locally` and never overwrites.
 * - The admin's own promotions can be turned on and off.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import { discountUsage, promotionShape } from "$lib/server/admin-api/discounts";
import { generateCodes } from "$lib/server/shop/promotion-form";
import {
  addRedeemCodes,
  MAX_REDEEM_CODES_PER_CALL,
} from "$plugins/shop/discount-service";
import {
  shopDiscountCodes,
  type ShopDiscountCode,
} from "$plugins/shop/schema-discount";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import type { Actions, PageServerLoad } from "./$types";
import * as m from "$lib/paraglide/messages";

const CODE_PAGE = 200;

function guard(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin"))
    throw error(403, "Only admins and super admins can access this area.");
  return locals.user;
}

async function loadRow(
  d1: D1Database,
  id: string,
): Promise<ShopDiscountCode | null> {
  return (
    (await drizzle(d1)
      .select()
      .from(shopDiscountCodes)
      .where(eq(shopDiscountCodes.id, id))
      .limit(1)
      .get()) ?? null
  );
}

export const load: PageServerLoad = async ({ locals, platform, params }) => {
  guard(locals);
  const d1 = platform?.env?.DB;
  if (!d1) throw error(503, "Platform not ready");
  const row = await loadRow(d1, params.id);
  if (!row) throw error(404, "Not found");
  // A simple (v1) code has its own, smaller edit page.
  if (row.engineVersion !== 2)
    throw redirect(303, `/admin/shop/discounts/${row.id}/edit`);
  const usage = await discountUsage(d1, row.id);
  const codes =
    (
      await d1
        .prepare(
          `SELECT rc.id, rc.code, rc.status, rc.max_uses, rc.expires_at,
                  rc.customer_email, rc.customer_phone, rc.created_at,
                  (SELECT COUNT(*) FROM shop_discount_redemptions r WHERE r.redeem_code_id = rc.id) AS uses
           FROM shop_discount_redeem_codes rc
           WHERE rc.discount_id = ?1
           ORDER BY rc.created_at DESC, rc.id LIMIT ?2`,
        )
        .bind(row.id, CODE_PAGE)
        .all<{
          id: string;
          code: string;
          status: string;
          max_uses: number | null;
          expires_at: string | null;
          customer_email: string | null;
          customer_phone: string | null;
          created_at: string;
          uses: number;
        }>()
    ).results ?? [];
  const total =
    (
      await d1
        .prepare(
          `SELECT COUNT(*) AS n FROM shop_discount_redeem_codes WHERE discount_id = ?1`,
        )
        .bind(row.id)
        .first<{ n: number }>()
    )?.n ?? 0;
  const source = row.source ?? "admin";
  return {
    promotion: {
      id: row.id,
      shape: promotionShape(row),
      source,
      managedByConnector: source.startsWith("connector:"),
      method: row.method,
      codeSetKind: row.codeSetKind,
      active: row.active,
      pausedLocally: Boolean(row.pausedLocally),
      redemptionScope: row.redemptionScope,
    },
    usage,
    codes,
    codeTotal: total,
    codePage: CODE_PAGE,
    maxBatch: MAX_REDEEM_CODES_PER_CALL,
  };
};

export const actions: Actions = {
  /** Generate personal codes: N random ones, or one per email (bound). */
  generate: async ({ request, locals, platform, params }) => {
    const user = guard(locals);
    const d1 = platform?.env?.DB;
    if (!d1) return fail(503, { error: "Platform not ready" });
    const row = await loadRow(d1, params.id);
    if (!row || row.engineVersion !== 2)
      return fail(404, { error: m.admin_err_not_found() });
    if (row.method !== "code" || row.codeSetKind !== "unique")
      return fail(400, { error: "This promotion doesn't use personal codes." });
    const fd = await request.formData();
    const prefix = String(fd.get("prefix") ?? "").trim();
    const emails = String(fd.get("emails") ?? "")
      .split(/[\s,;]+/)
      .map((e) => e.trim().toLowerCase())
      .filter(Boolean);
    const count = emails.length || Number(String(fd.get("count") ?? "0"));
    if (
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > MAX_REDEEM_CODES_PER_CALL
    )
      return fail(400, {
        error: `Generate between 1 and ${MAX_REDEEM_CODES_PER_CALL} codes at a time.`,
      });
    const set = JSON.parse(String(row.codeSetJson ?? "{}")) as {
      unique?: {
        max_uses_per_code?: number | null;
        expiry?: { mode: string; days_from_issue?: number; at?: string };
      };
    };
    const u = set.unique ?? {};
    const expiresAt =
      u.expiry?.mode === "relative" && u.expiry.days_from_issue
        ? new Date(
            Date.now() + u.expiry.days_from_issue * 86_400_000,
          ).toISOString()
        : u.expiry?.mode === "absolute"
          ? (u.expiry.at ?? null)
          : null;
    const batchId = `adm_${Date.now().toString(36)}`;
    const texts = generateCodes(prefix, count);
    const results = await addRedeemCodes(
      d1,
      row.id,
      texts.map((code, i) => ({
        code,
        maxUses: u.max_uses_per_code ?? 1,
        expiresAt,
        customerEmail: emails[i] ?? null,
        batchId,
      })),
      { codeRule: "contract" },
    );
    const created = results.filter((r) => r.result === "created").length;
    const failed = results.filter((r) => r.result !== "created");
    await logAudit(d1, user.id, "discount.codes_added", row.id, {
      created,
      batch: batchId,
    });
    if (failed.length)
      return fail(400, {
        error: `${created} created; ${failed.length} refused: ${failed
          .slice(0, 3)
          .map((f) => `${f.code} (${f.error ?? f.result})`)
          .join(", ")}`,
      });
    return { success: true, created, batch: batchId };
  },

  /** Pause or resume on this site only (connector-managed promotions). */
  pauseHere: async ({ locals, platform, params }) => {
    const user = guard(locals);
    const d1 = platform?.env?.DB;
    if (!d1) return fail(503, { error: "Platform not ready" });
    const row = await loadRow(d1, params.id);
    if (!row || row.engineVersion !== 2)
      return fail(404, { error: m.admin_err_not_found() });
    const next = !row.pausedLocally;
    await d1
      .prepare(
        `UPDATE shop_discount_codes SET paused_locally = ?2, updated_at = ?3 WHERE id = ?1`,
      )
      .bind(row.id, next ? 1 : 0, new Date().toISOString())
      .run();
    await logAudit(d1, user.id, "discount.updated", row.id, {
      change: `paused_locally → ${next}`,
    });
    return { success: true };
  },

  /** On / off for the admin's own promotions. */
  toggle: async ({ locals, platform, params }) => {
    const user = guard(locals);
    const d1 = platform?.env?.DB;
    if (!d1) return fail(503, { error: "Platform not ready" });
    const row = await loadRow(d1, params.id);
    if (!row || row.engineVersion !== 2)
      return fail(404, { error: m.admin_err_not_found() });
    if ((row.source ?? "admin").startsWith("connector:"))
      return fail(409, {
        error: "Managed by a connector: use Pause on this site.",
      });
    const next = !row.active;
    await d1
      .prepare(
        `UPDATE shop_discount_codes SET active = ?2, status = ?3, updated_at = ?4 WHERE id = ?1`,
      )
      .bind(
        row.id,
        next ? 1 : 0,
        next ? "active" : "paused",
        new Date().toISOString(),
      )
      .run();
    await logAudit(d1, user.id, "discount.updated", row.id, {
      change: `active → ${next}`,
    });
    return { success: true };
  },
};
