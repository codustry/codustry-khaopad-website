/**
 * /admin/shop/payments — direct PromptPay settings (PR 4).
 *
 * The merchant PromptPay ID and account name live in site_settings
 * (`shop.payments.promptpayDirect`). Admin+ (same gate as site
 * settings): this decides where customers send money. Audit-logged.
 * Gateway credentials stay on the Credentials page.
 */
import { error, fail, redirect } from "@sveltejs/kit";
import { canManageSettings } from "$lib/server/auth/permissions";
import { logAudit } from "$lib/server/audit";
import {
  MAX_HOLD_HOURS,
  parsePromptpayDirectSettings,
  promptpayDirectProblem,
  qrSvgDataUrl,
} from "$plugins/shop/promptpay-direct";
import {
  readPromptpayDirectSettings,
  savePromptpayDirectSettings,
} from "$plugins/shop/promptpay-direct.server";
import {
  maskTail,
  promptpayPayload,
  promptpayTarget,
} from "$plugins/shop/promptpay";
import {
  readSlipSettings,
  resolveSlipVerifier,
  saveSlipSettings,
  slipBucket,
} from "$plugins/shop/slip-service.server";
import {
  MAX_SLIP_AGE_HOURS,
  MAX_SLIP_RETENTION_DAYS,
  MIN_SLIP_RETENTION_DAYS,
  parseSlipSettings,
} from "$plugins/shop/slip-settings";
import { OPEN_SLIP_STATUSES } from "$plugins/shop/slip-check";
import * as m from "$lib/paraglide/messages";
import type { Actions, PageServerLoad } from "./$types";

function requireManager(locals: App.Locals) {
  if (!locals.user) throw redirect(302, "/admin/login");
  if (!canManageSettings(locals.user)) {
    throw error(403, "Only admins can manage payment settings");
  }
}

function previewFor(promptpayId: string): string | null {
  const target = promptpayTarget(promptpayId);
  return target ? qrSvgDataUrl(promptpayPayload(target)) : null;
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  requireManager(locals);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");
  const [settings, slips, verifier, openRow] = await Promise.all([
    readPromptpayDirectSettings(env.DB),
    readSlipSettings(env.DB),
    resolveSlipVerifier(env),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM shop_slip_checks
        WHERE status IN (${OPEN_SLIP_STATUSES.map((s) => `'${s}'`).join(",")})`,
    )
      .first<{ n: number }>()
      .catch(() => null),
  ]);
  return {
    settings,
    ready: promptpayDirectProblem(settings) === null,
    preview: previewFor(settings.promptpayId),
    maxHoldHours: MAX_HOLD_HOURS,
    slips,
    // Only the provider's name: the key never leaves the server.
    slipProvider: verifier?.name ?? null,
    slipStorageReady: slipBucket(env) !== null,
    openSlips: openRow?.n ?? 0,
    slipLimits: {
      minRetention: MIN_SLIP_RETENTION_DAYS,
      maxRetention: MAX_SLIP_RETENTION_DAYS,
      maxAgeHours: MAX_SLIP_AGE_HOURS,
    },
  };
};

export const actions: Actions = {
  save: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const values = parsePromptpayDirectSettings({
      enabled: form.get("enabled") === "on",
      promptpayId: String(form.get("promptpayId") ?? ""),
      accountName: String(form.get("accountName") ?? ""),
      holdHours: Number(form.get("holdHours") ?? ""),
    });
    // An ID is checked whenever one is typed; the name only matters when
    // the method is switched on.
    if (values.promptpayId && !promptpayTarget(values.promptpayId)) {
      return fail(400, { error: m.shop_ppd_err_id(), values });
    }
    if (values.enabled && !promptpayTarget(values.promptpayId)) {
      return fail(400, { error: m.shop_ppd_err_id(), values });
    }
    if (values.enabled && !values.accountName) {
      return fail(400, { error: m.shop_ppd_err_name(), values });
    }
    await savePromptpayDirectSettings(env.DB, values);
    await logAudit(
      env.DB,
      locals.user!.id,
      "settings.update",
      "shop.payments.promptpayDirect",
      {
        enabled: values.enabled,
        promptpayId: maskTail(values.promptpayId.replace(/[^0-9]/g, "")),
        holdHours: values.holdHours,
      },
    );
    return { saved: true };
  },

  saveSlips: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const retention = Number(form.get("retentionDays") ?? "");
    const maxAge = Number(form.get("maxAgeHours") ?? "");
    if (
      !Number.isInteger(retention) ||
      retention < MIN_SLIP_RETENTION_DAYS ||
      retention > MAX_SLIP_RETENTION_DAYS
    ) {
      return fail(400, {
        slipError: m.shop_slip_err_retention({
          min: MIN_SLIP_RETENTION_DAYS,
          max: MAX_SLIP_RETENTION_DAYS,
        }),
      });
    }
    if (
      !Number.isInteger(maxAge) ||
      maxAge < 1 ||
      maxAge > MAX_SLIP_AGE_HOURS
    ) {
      return fail(400, {
        slipError: m.shop_slip_err_max_age({ max: MAX_SLIP_AGE_HOURS }),
      });
    }
    const values = parseSlipSettings({
      uploadsEnabled: form.get("uploadsEnabled") === "on",
      autoApprove: form.get("autoApprove") === "on",
      retentionDays: retention,
      maxAgeHours: maxAge,
    });
    await saveSlipSettings(env.DB, values);
    await logAudit(
      env.DB,
      locals.user!.id,
      "settings.update",
      "shop.payments.slips",
      values,
    );
    return { slipSaved: true };
  },
};
