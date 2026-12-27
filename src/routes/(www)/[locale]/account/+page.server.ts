/**
 * /[locale]/account — customer account page (v3.17, #160 Phase D1).
 *
 * Signed out: an email-OTP login form (client-side fetches against the
 * Better Auth endpoints /api/auth/email-otp/send-verification-otp and
 * /api/auth/sign-in/email-otp — the same mounted handler the admin
 * login uses, different flow).
 *
 * Signed in: order history matched by the VERIFIED session email (see
 * listOrdersForCustomer for why email, not user id) + saved-address
 * CRUD via form actions. Works for any signed-in role — a staff member
 * shopping their own store sees their orders too.
 */
import { error, fail } from "@sveltejs/kit";
import { toLocale } from "$lib/i18n";
import {
  createAddress,
  deleteAddress,
  listAddresses,
  listOrdersForCustomer,
  updateAddress,
} from "$lib/server/account";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import {
  consentRecordFor,
  consentSettings,
  getMarketingConsent,
  NO_CHANNELS,
  recordConsentEvent,
  setMarketingConsent,
  writeConsentCookie,
} from "$lib/server/consent";
import { requestIpHash } from "$lib/server/forms";
import type { Actions, PageServerLoad } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const load: PageServerLoad = async ({ locals, platform, params }) => {
  await requireShopEnabled(locals);
  const locale = toLocale(params.locale);
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  if (!locals.user) {
    return { locale, account: null };
  }

  const [orders, addresses, marketing] = await Promise.all([
    listOrdersForCustomer(env.DB, {
      email: locals.user.email,
      emailVerified: locals.user.emailVerified,
    }),
    listAddresses(env.DB, locals.user.id),
    getMarketingConsent(env.DB, locals.user.email).catch(() => null),
  ]);

  return {
    locale,
    account: {
      email: locals.user.email,
      orders: orders.map((o) => ({
        orderNumber: o.orderNumber,
        status: o.status,
        totalSatang: o.totalSatang,
        createdAt: o.createdAt,
      })),
      addresses,
      // PDPA: current per-channel marketing consent (default all off).
      marketing: {
        email: marketing?.email ?? false,
        line: marketing?.line ?? false,
        sms: marketing?.sms ?? false,
      },
    },
  };
};

function addressFromForm(fd: FormData) {
  return {
    name: String(fd.get("name") ?? ""),
    line1: String(fd.get("line1") ?? ""),
    line2: String(fd.get("line2") ?? "") || null,
    city: String(fd.get("city") ?? ""),
    region: String(fd.get("region") ?? "") || null,
    postalCode: String(fd.get("postalCode") ?? ""),
    countryCode: String(fd.get("countryCode") ?? ""),
    phone: String(fd.get("phone") ?? "") || null,
    isDefault: fd.get("isDefault") === "on" || fd.get("isDefault") === "true",
  };
}

export const actions: Actions = {
  addAddress: async ({ request, locals, platform }) => {
    await requireShopEnabled(locals);
    if (!locals.user) return fail(401, { error: "Sign in first" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const result = await createAddress(
      env.DB,
      locals.user.id,
      addressFromForm(await request.formData()),
    );
    if (!result.ok) return fail(400, { error: result.error });
    return { success: true };
  },

  updateAddress: async ({ request, locals, platform }) => {
    await requireShopEnabled(locals);
    if (!locals.user) return fail(401, { error: "Sign in first" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const addressId = String(fd.get("addressId") ?? "");
    if (!addressId) return fail(400, { error: "Missing address id" });
    const result = await updateAddress(
      env.DB,
      locals.user.id,
      addressId,
      addressFromForm(fd),
    );
    if (!result.ok) return fail(400, { error: result.error });
    return { success: true };
  },

  // PDPA consent v2: change marketing channels. Each change is logged.
  marketingConsent: async ({ request, locals, platform, getClientAddress }) => {
    await requireShopEnabled(locals);
    if (!locals.user) return fail(401, { error: "Sign in first" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const { policyVersion } = consentSettings(
      await locals.content.getSettings().catch(() => null),
    );
    await setMarketingConsent(env.DB, {
      email: locals.user.email,
      userId: locals.user.id,
      channels: {
        email: fd.get("email") === "on",
        line: fd.get("line") === "on",
        sms: fd.get("sms") === "on",
      },
      policyVersion,
      source: "account",
      ipHash:
        (await requestIpHash(getClientAddress, env.BETTER_AUTH_SECRET)) ?? null,
    });
    return { success: true, consentSaved: true };
  },

  // Withdraw everything in one step: every marketing channel and every
  // optional cookie purpose. Both are logged; the cookie is rewritten so
  // client-side tags stop on the next page.
  withdrawAll: async ({ locals, platform, cookies, getClientAddress }) => {
    await requireShopEnabled(locals);
    if (!locals.user) return fail(401, { error: "Sign in first" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const { policyVersion } = consentSettings(
      await locals.content.getSettings().catch(() => null),
    );
    const ipHash =
      (await requestIpHash(getClientAddress, env.BETTER_AUTH_SECRET)) ?? null;
    await setMarketingConsent(env.DB, {
      email: locals.user.email,
      userId: locals.user.id,
      channels: { ...NO_CHANNELS },
      policyVersion,
      source: "account",
      ipHash,
    });
    const previous = parseConsent(cookies.get(CONSENT_COOKIE));
    const record = consentRecordFor(
      { analytics: false, marketing: false, personalisation: false },
      policyVersion,
      previous.id,
    );
    await recordConsentEvent(env.DB, {
      userId: locals.user.id,
      anonId: record.id,
      purposes: { analytics: false, marketing: false, personalisation: false },
      policyVersion,
      source: "account",
      ipHash,
    });
    writeConsentCookie(cookies, record);
    return { success: true, withdrawn: true };
  },

  deleteAddress: async ({ request, locals, platform }) => {
    await requireShopEnabled(locals);
    if (!locals.user) return fail(401, { error: "Sign in first" });
    const env = platform?.env;
    if (!env) return fail(503, { error: "Platform not ready" });
    const fd = await request.formData();
    const addressId = String(fd.get("addressId") ?? "");
    if (!addressId) return fail(400, { error: "Missing address id" });
    await deleteAddress(env.DB, locals.user.id, addressId);
    return { success: true };
  },
};
