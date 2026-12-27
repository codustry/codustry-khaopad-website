import { HAS_CODE_PRIVACY_PAGE } from "$lib/marketing/legal";
import { loadNavigation, navItemHref } from "$lib/server/content/navigation";
import type { Locale } from "$lib/server/content/types";
import { CartService } from "$plugins/shop/cart-service";
import { readCartSession } from "$plugins/shop/cart-cookie";
import { resolveFeedUrl } from "$plugins/careers/service";
import { publicSiteSettings } from "$lib/server/public-settings";
import { requestSettings } from "$lib/server/plugins/enabled";
import { isPluginEnabled } from "$lib/plugins/optional";
import {
  CLOUDFLARE_WEB_ANALYTICS_CSP,
  mergeCspAdditions,
  pixelCsp,
} from "$lib/server/http/csp";
import { pixelConfigFromSettings } from "$lib/marketing/pixels";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = async ({
  locals,
  cookies,
  platform,
  depends,
}) => {
  depends("/api/shop/cart");
  // The independent reads run together: on an uncached render they were
  // three-plus sequential D1 round trips before the page could start.
  // `requestSettings` shares this read with the page load (the shop
  // gate on engine shop routes reads the same promise).
  const [siteSettings, privacyPage, nav, cartCount] = await Promise.all([
    requestSettings(locals),
    locals.content.getPageBySlug("privacy-policy").catch(() => null),
    loadNavigation(locals.content, ["primary", "footer"]),
    loadCartItemCount(),
  ]);
  // Optional shop plugin (off by default): while it is off the
  // storefront has no shop at all, so no cart badge and no Shop / cart /
  // account links in the default header. Read per request, so turning
  // it on in Settings needs no redeploy. (The cart count only ever READS
  // an existing cookie; it never mints one, so running it in parallel
  // costs a shop-less site nothing.)
  const hasShop = isPluginEnabled("shop", siteSettings?.enabledPlugins ?? []);
  const cartItemCount = hasShop ? cartCount : 0;
  // Never read the consent cookie (or any other per-visitor value that
  // ends up in the page) here for rendering. Cookieless responses are
  // edge-cached by URL and served to everyone, so the SSR output must
  // be the same for every visitor. The browser reads its own consent
  // cookie after hydration (see +layout.svelte, readConsentCookie).
  // Requests that DO carry a consent/cart/session cookie are sent
  // `private, no-store` by the cache policy, so the cart badge below
  // never reaches a shared cache. See $lib/server/http/cache-policy.ts.

  // The Web Analytics beacon needs its two origins in the CSP; add them
  // only when a token is configured.
  // Marketing pixels: their origins are allowed only for destinations
  // with an id set; the browser loader still waits for the visitor's
  // own opt-in before loading any of them.
  const csp = mergeCspAdditions(
    siteSettings?.cfaToken ? CLOUDFLARE_WEB_ANALYTICS_CSP : null,
    pixelCsp(pixelConfigFromSettings(siteSettings)),
  );
  if (csp) locals.cspAdditions = csp;

  // Only offer the cookie banner's "learn more" link when a privacy page
  // actually exists. The href used to be hardcoded, so every install
  // without a page at /privacy-policy shipped a 404 on its consent
  // banner — the one link on that banner that legally ought to work.
  // Looked up rather than configured so it self-corrects when an operator
  // publishes (or unpublishes) the page.
  // Codustry: the privacy policy is a code route
  // (src/routes/(www)/[locale]/privacy-policy), so it always exists.
  const hasPrivacyPage =
    HAS_CODE_PRIVACY_PAGE ||
    (!!privacyPage &&
      (privacyPage as { status?: string }).status === "published");

  // v1.7b: pre-resolve the primary + footer menus into render-ready
  // arrays so the layout's header/footer can iterate without doing
  // any database work itself.
  const locale = (locals.locale ?? "en") as Locale;
  const renderMenu = (key: string) => {
    const menu = nav.menus[key];
    if (!menu) return [];
    return menu.items
      .filter((it) => !it.parentId)
      .sort((a, b) => a.position - b.position)
      .map((it) => ({
        id: it.id,
        href: navItemHref(it, locale, nav),
        label: it.labels[locale] ?? it.labels.en ?? "",
      }))
      .filter((x) => x.label && x.href !== "#");
  };

  // Header cart badge. `readCartSession` rather than `ensureCartSession`
  // so a visitor who never touched the shop doesn't get a cart cookie
  // minted on every page of the site. `depends` lets the cart page's
  // existing `invalidate('/api/shop/cart')` refresh the badge without a
  // full reload, so the count stays live after add/remove/qty changes.
  async function loadCartItemCount(): Promise<number> {
    const env = platform?.env;
    if (!env) return 0;
    // No cart cookie means no cart yet — skip the query entirely rather
    // than calling ensureCart(), which would INSERT an empty cart row
    // for every anonymous visitor who merely loaded the home page.
    const sessionId = readCartSession(cookies);
    if (!sessionId) return 0;
    try {
      const svc = new CartService(env.DB);
      const cart = await svc.findCart({
        sessionId,
        userId: locals.user?.id ?? null,
      });
      if (!cart) return 0;
      const items = await svc.listCartItems(cart.id);
      return items.reduce((sum, i) => sum + i.quantity, 0);
    } catch {
      // A broken cart query must never take the whole site down —
      // degrade to a badge-less cart icon.
      return 0;
    }
  }

  // Careers nav entry — shown only when a feed URL is configured. The
  // route itself 404s when unset, so rendering the link unconditionally
  // would advertise a dead page on every install that doesn't recruit.
  const hasCareers = resolveFeedUrl(platform?.env) !== null;

  // v5.1 SF-06: the site's own one-line description for meta tags and
  // the home hero — the operator's hero subtitle (per locale, English
  // fallback). Null falls back to a neutral message, never engine copy.
  const heroSubtitle = siteSettings?.homepageHeroSubtitle as
    Partial<Record<Locale, string>> | undefined;
  const siteDescription =
    heroSubtitle?.[locale]?.trim() || heroSubtitle?.en?.trim() || null;

  return {
    locale: locals.locale,
    siteDescription,
    // Only the keys public components read; never secrets such as
    // newsletter.resendKey or operator contact details.
    siteSettings: publicSiteSettings(siteSettings),
    hasPrivacyPage,
    hasCareers,
    hasShop,
    // Resized shop images need Cloudflare Image Transformations on the
    // zone; opt-in per deployment (see $lib/shop/image).
    imageTransforms: platform?.env?.IMAGE_TRANSFORMS === "true",
    cartItemCount,
    nav: {
      primary: renderMenu("primary"),
      footer: renderMenu("footer"),
    },
  };
};
