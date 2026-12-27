/**
 * /admin/shop/payments — direct PromptPay (PR 4), transfer slips (PR 5)
 * and cash on delivery (PR 7) settings.
 *
 * The merchant PromptPay ID and account name live in site_settings
 * (`shop.payments.promptpayDirect`). Admin+ (same gate as site
 * settings): this decides where customers send money. Audit-logged.
 * Gateway credentials stay on the Credentials page.
 *
 * One form, one save: the page posts PromptPay, slip and COD settings
 * together to `?/save`. Every section is validated before anything is
 * written, so a bad COD fee never leaves PromptPay half-saved.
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

type Section = "promptpay" | "slips" | "cod";
type Problem = { section: Section; message: string };

function parsePromptpay(form: FormData) {
  const values = parsePromptpayDirectSettings({
    enabled: form.get("enabled") === "on",
    promptpayId: String(form.get("promptpayId") ?? ""),
    accountName: String(form.get("accountName") ?? ""),
    holdHours: Number(form.get("holdHours") ?? ""),
  });
  // An ID is checked whenever one is typed; the name only matters when
  // the method is switched on.
  let problem: string | null = null;
  if (values.promptpayId && !promptpayTarget(values.promptpayId)) {
    problem = m.shop_ppd_err_id();
  } else if (values.enabled && !promptpayTarget(values.promptpayId)) {
    problem = m.shop_ppd_err_id();
  } else if (values.enabled && !values.accountName) {
    problem = m.shop_ppd_err_name();
  }
  return { values, problem };
}

function parseSlips(form: FormData) {
  const retention = Number(form.get("retentionDays") ?? "");
  const maxAge = Number(form.get("maxAgeHours") ?? "");
  if (
    !Number.isInteger(retention) ||
    retention < MIN_SLIP_RETENTION_DAYS ||
    retention > MAX_SLIP_RETENTION_DAYS
  ) {
    return {
      values: null,
      problem: m.shop_slip_err_retention({
        min: MIN_SLIP_RETENTION_DAYS,
        max: MAX_SLIP_RETENTION_DAYS,
      }),
    };
  }
  if (!Number.isInteger(maxAge) || maxAge < 1 || maxAge > MAX_SLIP_AGE_HOURS) {
    return {
      values: null,
      problem: m.shop_slip_err_max_age({ max: MAX_SLIP_AGE_HOURS }),
    };
  }
  const values = parseSlipSettings({
    uploadsEnabled: form.get("uploadsEnabled") === "on",
    autoApprove: form.get("autoApprove") === "on",
    retentionDays: retention,
    maxAgeHours: maxAge,
  });
  return { values, problem: null };
}

async function parseCod(form: FormData, db: D1Database) {
  const fee = bahtField(form.get("codFee"));
  const max = bahtField(form.get("codMaxOrder"));
  if (fee === null || fee > COD_LIMITS.maxFeeSatang) {
    return {
      values: null,
      problem: m.shop_cod_err_fee({ max: COD_LIMITS.maxFeeSatang / 100 }),
    };
  }
  if (max === null || max > COD_LIMITS.maxOrderSatang) {
    return { values: null, problem: m.shop_cod_err_max() };
  }
  // Only zones that exist; an unknown id is dropped, never stored.
  const known = new Set(
    (
      await drizzle(db)
        .select({ id: shopShippingZones.id })
        .from(shopShippingZones)
        .all()
    ).map((z) => z.id),
  );
  const zones = form
    .getAll("codZones")
    .map(String)
    .filter((z) => known.has(z));
  const values = parseCodSettings({
    enabled: form.get("codEnabled") === "on",
    feeSatang: fee,
    maxOrderSatang: max,
    allowedZones: zones,
  });
  return { values, problem: null };
}

export const actions: Actions = {
  /** PromptPay (PR 4), slips (PR 5) and COD (PR 7) in one save. Admin+, audit-logged per section. */
  save: async ({ request, locals, platform }) => {
    requireManager(locals);
    const env = platform?.env;
    if (!env) throw error(503, "Platform not ready");
    const form = await request.formData();

    const ppd = parsePromptpay(form);
    const slips = parseSlips(form);
    const cod = await parseCod(form, env.DB);
    const problems: Problem[] = [];
    if (ppd.problem)
      problems.push({ section: "promptpay", message: ppd.problem });
    if (slips.problem)
      problems.push({ section: "slips", message: slips.problem });
    if (cod.problem) problems.push({ section: "cod", message: cod.problem });
    if (problems.length || !slips.values || !cod.values) {
      return fail(400, { problems });
    }

    await savePromptpayDirectSettings(env.DB, ppd.values);
    await saveSlipSettings(env.DB, slips.values);
    await saveCodSettings(env.DB, cod.values);
    const actor = locals.user!.id;
    await logAudit(
      env.DB,
      actor,
      "settings.update",
      "shop.payments.promptpayDirect",
      {
        enabled: ppd.values.enabled,
        promptpayId: maskTail(ppd.values.promptpayId.replace(/[^0-9]/g, "")),
        holdHours: ppd.values.holdHours,
      },
    );
    await logAudit(
      env.DB,
      actor,
      "settings.update",
      "shop.payments.slips",
      slips.values,
    );
    await logAudit(
      env.DB,
      actor,
      "settings.update",
      "shop.payments.cod",
      cod.values,
    );
    return { saved: true };
  },
};
