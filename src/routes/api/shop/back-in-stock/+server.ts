/**
 * POST /api/shop/back-in-stock — restock waitlist capture (v3.17 D4).
 *
 * Body: { variantId, email, locale? }. Guest-accessible (waitlists are
 * exactly for people without accounts), same-origin guarded like every
 * state-changing shop endpoint.
 *
 * Double opt-in (see $plugins/shop/back-in-stock): a new address gets a
 * confirmation link and no restock mail until it is clicked. A signed-in
 * customer subscribing their own verified address skips that step.
 * Rate-limited per client IP and per address, since each call can send
 * a confirmation mail to a third party.
 *
 * Response: { ok: true, confirmationRequired } — the same answer whether
 * or not the address was already on the list, so it confirms nothing.
 */
import { error, json } from "@sveltejs/kit";
import {
  backInStockDoubleOptIn,
  sendBackInStockConfirmation,
  subscribeBackInStock,
} from "$plugins/shop/back-in-stock";
import { requireSameOrigin } from "$lib/server/http/same-origin";
import {
  RATE_LIMITED_BODY,
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  shopRateLimitsEnabled,
  rateLimitStore,
} from "$lib/server/shop/rate-limit";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const POST: RequestHandler = async ({
  request,
  platform,
  url,
  locals,
}) => {
  await requireShopEnabled(locals);
  const guard = requireSameOrigin(request, url);
  if (guard) return guard;
  const env = platform?.env;
  if (!env) throw error(503, "Platform not ready");

  let body: { variantId?: string; email?: string; locale?: string };
  try {
    body = await request.json();
  } catch {
    return json({ ok: false, message: "Invalid JSON" }, { status: 400 });
  }
  if (!body.variantId || typeof body.variantId !== "string") {
    return json(
      { ok: false, message: "variantId is required" },
      { status: 400 },
    );
  }
  if (!body.email || typeof body.email !== "string") {
    return json({ ok: false, message: "email is required" }, { status: 400 });
  }

  if (shopRateLimitsEnabled(env)) {
    const ipOk = await hitRateLimit(
      rateLimitStore(env),
      SHOP_RATE_LIMITS.backInStockIp,
      clientIp(request),
    );
    const emailOk =
      ipOk &&
      (await hitRateLimit(
        rateLimitStore(env),
        SHOP_RATE_LIMITS.backInStockEmail,
        body.email,
      ));
    if (!ipOk || !emailOk) {
      return json(RATE_LIMITED_BODY, { status: 429 });
    }
  }

  const email = body.email.trim().toLowerCase();
  const user = locals.user;
  const ownAddress =
    !!user?.emailVerified && user.email.trim().toLowerCase() === email;
  const doubleOptIn = backInStockDoubleOptIn(env);

  const result = await subscribeBackInStock(env.DB, {
    variantId: body.variantId,
    email,
    locale: body.locale,
    confirmed: !doubleOptIn || ownAddress,
  });
  if (!result.ok) {
    return json(
      {
        ok: false,
        message:
          result.error === "INVALID_EMAIL"
            ? "Please enter a valid email address"
            : "Unknown variant",
      },
      { status: 400 },
    );
  }

  const confirmationRequired = doubleOptIn && !ownAddress;
  if (confirmationRequired && !result.confirmed) {
    await sendBackInStockConfirmation(env, env.DB, {
      variantId: body.variantId,
      email,
      locale: body.locale,
      token: result.token,
    });
  }
  return json({ ok: true, confirmationRequired });
};
