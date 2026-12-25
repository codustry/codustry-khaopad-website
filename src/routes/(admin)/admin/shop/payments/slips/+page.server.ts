/**
 * /admin/shop/payments/slips — transfer-slip review queue (0060).
 *
 * Admin+ (the same gate as "Record payment": approving records money).
 * Approve records the payment through the Record-payment path; reject
 * keeps the order pending and leaves a note the customer sees; delete
 * removes the slip image now (PDPA request). Every action is
 * audit-logged. The images are served by ./[id]/image, admin only.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import type { BackgroundPlatform } from "$lib/server/background";
import {
  approveSlip,
  deleteSlipImage,
  listSlipQueue,
  rejectSlip,
} from "$plugins/shop/slip-service.server";
import { parseChecks } from "$plugins/shop/slip-check";
import type { SlipQueueRow } from "$plugins/shop/slip-service.server";
import * as m from "$lib/paraglide/messages";
import type { Actions, PageServerLoad } from "./$types";

function requireAdmin(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!hasRole(locals.user, "admin")) {
    throw error(403, "Only admins can review transfer slips.");
  }
  return locals.user;
}

/** What the page needs of a check; never the raw QR or the R2 key. */
function view(row: SlipQueueRow) {
  return {
    id: row.id,
    orderId: row.orderId,
    orderNumber: row.orderNumber,
    orderTotalSatang: row.orderTotalSatang,
    orderPayable:
      row.orderFinancialStatus === "pending" && row.orderStatus === "pending",
    orderFinancialStatus: row.orderFinancialStatus,
    source: row.source,
    hasImage: !!row.slipR2Key,
    transRef: row.transRef,
    expectedSatang: row.expectedSatang,
    slipAmountSatang: row.slipAmountSatang,
    slipAt: row.slipAt,
    receiverProxy: row.receiverProxy,
    checks: parseChecks(row.checksJson),
    provider: row.provider,
    providerStatus: row.providerStatus,
    providerNote: row.providerNote,
    status: row.status,
    approvedVia: row.approvedVia,
    decidedAt: row.decidedAt,
    decisionNote: row.decisionNote,
    customerNote: row.customerNote,
    createdAt: row.createdAt,
  };
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  requireAdmin(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const { open, decided } = await listSlipQueue(env.DB);
  return { open: open.map(view), decided: decided.map(view) };
};

const ERRORS: Record<string, () => string> = {
  not_found: m.shop_slips_err_state,
  state: m.shop_slips_err_state,
  note_required: m.shop_slips_note_required,
  order: m.shop_slips_err_order,
  db: m.shop_slips_err_generic,
};

export const actions: Actions = {
  approve: async ({ request, locals, platform, url }) => {
    const user = requireAdmin(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const checkId = String(form.get("checkId") ?? "");
    const note = String(form.get("note") ?? "").slice(0, 500);
    const res = await approveSlip(
      {
        env,
        content: locals.content,
        url,
        request,
        platform: platform as BackgroundPlatform | undefined,
      },
      { checkId, actorId: user.id, note, via: "staff" },
    );
    if (!res.ok) {
      return fail(res.reason === "note_required" ? 400 : 409, {
        checkId,
        error: (ERRORS[res.reason] ?? m.shop_slips_err_generic)(),
      });
    }
    if (!res.already) {
      await logAudit(env.DB, user.id, "order.slip_approved", checkId, {
        transactionId: res.paymentTxId,
        unapplied: res.unapplied === true,
      });
    }
    return { checkId, done: "approved" as const };
  },

  reject: async ({ request, locals, platform }) => {
    const user = requireAdmin(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const checkId = String(form.get("checkId") ?? "");
    const res = await rejectSlip(env.DB, {
      checkId,
      actorId: user.id,
      customerNote: String(form.get("customerNote") ?? ""),
      note: String(form.get("note") ?? ""),
    });
    if (!res.ok) {
      return fail(res.reason === "note_required" ? 400 : 409, {
        checkId,
        error:
          res.reason === "note_required"
            ? m.shop_slips_customer_note_required()
            : m.shop_slips_err_state(),
      });
    }
    await logAudit(env.DB, user.id, "order.slip_rejected", checkId, {});
    return { checkId, done: "rejected" as const };
  },

  deleteImage: async ({ request, locals, platform }) => {
    const user = requireAdmin(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const checkId = String(form.get("checkId") ?? "");
    const deleted = await deleteSlipImage(env, checkId);
    if (deleted) {
      await logAudit(env.DB, user.id, "order.slip_image_deleted", checkId, {});
    }
    return { checkId, done: "deleted" as const };
  },
};
