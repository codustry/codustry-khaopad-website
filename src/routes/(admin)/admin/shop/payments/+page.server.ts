/**
 * /admin/shop/payments — direct PromptPay (PR 4), transfer slips (PR 5)
 * and cash on delivery (PR 7) settings.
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
import { COD_LIMITS, parseCodSettings } from "$plugins/shop/cod";
import { readCodSettings, saveCodSettings } from "$plugins/shop/cod.server";
import { parseBahtToSatang } from "$plugins/shop/money";
import { shopShippingZones } from "$plugins/shop/schema-shipping-tax";
import { drizzle } from "drizzle-orm/d1";
import { asc } from "drizzle-orm";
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
  const [settings, slips, verifier, openRow, cod, zones] = await Promise.all([
    readPromptpayDirectSettings(env.DB),
    readSlipSettings(env.DB),
    resolveSlipVerifier(env),
    env.DB.prepare(
      `SELECT COUNT(*) AS n FROM shop_slip_checks
        WHERE status IN (${OPEN_SLIP_STATUSES.map((s) => `'${s}'`).join(",")})`,
    )
      .first<{ n: number }>()
      .catch(() => null),
    readCodSettings(env.DB),
    drizzle(env.DB)
      .select({ id: shopShippingZones.id, name: shopShippingZones.name })
      .from(shopShippingZones)
      .orderBy(asc(shopShippingZones.priority))
      .all()
      .catch(() => []),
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
    cod,
    shippingZones: zones,
    codLimits: COD_LIMITS,
  };
};

/** "" → 0; otherwise baht with up to 2 decimals → satang, or null. */
function bahtField(v: FormDataEntryValue | null): number | null {
  const s = String(v ?? "").trim();
  if (s === "") return 0;
  const n = parseBahtToSatang(s);
  return n === null || n < 0 ? null : n;
}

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

  /** PR 7: cash on delivery. Admin+, audit-logged. */
  saveCod: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();
    const fee = bahtField(form.get("fee"));
    const max = bahtField(form.get("maxOrder"));
    if (fee === null || fee > COD_LIMITS.maxFeeSatang) {
      return fail(400, {
        codError: m.shop_cod_err_fee({ max: COD_LIMITS.maxFeeSatang / 100 }),
      });
    }
    if (max === null || max > COD_LIMITS.maxOrderSatang) {
      return fail(400, { codError: m.shop_cod_err_max() });
    }
    // Only zones that exist; an unknown id is dropped, never stored.
    const known = new Set(
      (
        await drizzle(env.DB)
          .select({ id: shopShippingZones.id })
          .from(shopShippingZones)
          .all()
      ).map((z) => z.id),
    );
    const zones = form
      .getAll("zones")
      .map(String)
      .filter((z) => known.has(z));
    const values = parseCodSettings({
      enabled: form.get("enabled") === "on",
      feeSatang: fee,
      maxOrderSatang: max,
      allowedZones: zones,
    });
    await saveCodSettings(env.DB, values);
    await logAudit(
      env.DB,
      locals.user!.id,
      "settings.update",
      "shop.payments.cod",
      values,
    );
    return { codSaved: true };
  },
};
