/**
 * /lookup — order lookup form for guests.
 *
 * Enter order number + email → 302 to /order/[orderNumber]?email=...
 * The order page validates the (orderNumber, email) tuple before
 * revealing details, so this route is safe to leave unauthenticated.
 */
import { fail, redirect } from "@sveltejs/kit";
import { localePath, toLocale } from "$lib/i18n";
import { OrderService } from "$plugins/shop/order-service";
import {
  SHOP_RATE_LIMITS,
  clientIp,
  hitRateLimit,
  isRateLimited,
  shopRateLimitsEnabled,
  rateLimitStore,
} from "$lib/server/shop/rate-limit";
import type { Actions, PageServerLoad } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

/** No data to load; present only so a GET is gated like the action. */
export const load: PageServerLoad = async ({ locals }) => {
  await requireShopEnabled(locals);
};

export const actions: Actions = {
  default: async ({ locals, request, platform, params }) => {
    await requireShopEnabled(locals);
    const env = platform?.env;
    // Errors are returned as CODES and mapped to Paraglide messages in
    // the page, so the visitor sees them in their own locale — the whole
    // reason this route moved under /[locale]/ (#141).
    if (!env) return fail(503, { errorCode: "platform" as const });
    const fd = await request.formData();
    const orderNumber = String(fd.get("orderNumber") ?? "").trim();
    const email = String(fd.get("email") ?? "").trim();
    if (!orderNumber || !email) {
      return fail(400, { errorCode: "required" as const });
    }
    // Order numbers are sequential: failed lookups are counted per client
    // IP, and past the limit the form refuses every lookup for a while —
    // so (number, email) pairs cannot be walked.
    const limitOn = shopRateLimitsEnabled(env);
    const ip = clientIp(request);
    const rule = SHOP_RATE_LIMITS.orderEmailFailures;
    if (limitOn && (await isRateLimited(rateLimitStore(env), rule, ip))) {
      return fail(429, { errorCode: "rate_limited" as const });
    }
    const svc = new OrderService(env.DB);
    const order = await svc.getOrderByNumber(orderNumber, email);
    if (!order) {
      if (limitOn) await hitRateLimit(rateLimitStore(env), rule, ip);
      return fail(404, { errorCode: "not_found" as const });
    }
    throw redirect(
      302,
      localePath(
        toLocale(params.locale),
        `/order/${orderNumber}?email=${encodeURIComponent(email)}`,
      ),
    );
  },
};
