/**
 * Copy the visitor's attribution cookie onto their cart.
 *
 * Called when the cart changes (add to cart) and at checkout start, so
 * the cart always carries what the visitor's CURRENT consent allows:
 * with no analytics consent the cart's attribution is cleared, and a
 * click id is kept only with marketing consent. createFromCart then
 * snapshots the cart's value onto the order.
 *
 * Best-effort: a failure here never blocks the cart or checkout.
 */
import type { Cookies } from "@sveltejs/kit";
import { drizzle } from "drizzle-orm/d1";
import { eq } from "drizzle-orm";
import { CONSENT_COOKIE, parseConsent } from "$lib/consent";
import {
  readAttributionCookie,
  type OrderAttribution,
} from "$lib/server/analytics/attribution";
import { shopCarts } from "$plugins/shop/schema-cart";

const ARTICLE_ID = /^[A-Za-z0-9_-]{1,64}$/;

export async function syncCartAttribution(
  d1: D1Database,
  cart: { id: string; attributionJson?: string | null },
  cookies: Cookies,
  extra: { referringArticleId?: string | null } = {},
): Promise<OrderAttribution | null> {
  try {
    const consent = parseConsent(cookies.get(CONSENT_COOKIE));
    const pair = readAttributionCookie(cookies, consent);
    let value: OrderAttribution | null = null;
    if (pair) {
      const previous = cart.attributionJson
        ? (JSON.parse(cart.attributionJson) as Partial<OrderAttribution>)
        : null;
      const article =
        extra.referringArticleId ?? previous?.referring_article_id ?? null;
      value = {
        first_touch: pair.first_touch,
        last_touch: pair.last_touch,
        discount_code: null,
        referring_article_id:
          article && ARTICLE_ID.test(article) ? article : null,
      };
    }
    const json = value ? JSON.stringify(value) : null;
    if (json !== (cart.attributionJson ?? null)) {
      await drizzle(d1)
        .update(shopCarts)
        .set({ attributionJson: json })
        .where(eq(shopCarts.id, cart.id));
      cart.attributionJson = json;
    }
    return value;
  } catch {
    return null;
  }
}
