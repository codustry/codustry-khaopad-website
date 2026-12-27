/**
 * Shareable discount link: `/discount/CODE?redirect=/th/products/kit`.
 * Remembers the code and sends the shopper on; the cart picks it up.
 */
import { cookieName } from "$lib/paraglide/runtime";
import { DEFAULT_LOCALE, localePath, toLocale } from "$lib/i18n";
import {
  normalizeDiscountCode,
  pendingDiscountSetCookie,
  safeRedirectPath,
} from "$lib/server/shop/discount-link";
import type { RequestHandler } from "./$types";
import { requireShopEnabled } from "$lib/server/plugins/enabled";

export const GET: RequestHandler = async ({ cookies, url, params, locals }) => {
  await requireShopEnabled(locals);
  const locale = toLocale(cookies.get(cookieName) ?? DEFAULT_LOCALE);
  const location = safeRedirectPath(
    url.searchParams.get("redirect"),
    localePath(locale, "/"),
  );
  const headers = new Headers({
    location,
    "cache-control": "private, no-store",
  });
  const code = normalizeDiscountCode(params.code);
  if (code)
    headers.append("set-cookie", pendingDiscountSetCookie(cookies, code, url));
  return new Response(null, { status: 302, headers });
};
