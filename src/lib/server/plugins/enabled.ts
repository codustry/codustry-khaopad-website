/**
 * Server-side resolution of the opt-in plugin set (#193).
 *
 * Split from `$lib/plugins/optional` because that module must stay
 * importable from the browser bundle; this one talks to the content
 * provider and is therefore server-only.
 */
import { error } from "@sveltejs/kit";
import {
  normalizeEnabledPlugins,
  isPluginEnabled,
  type OptionalPluginSlug,
} from "$lib/plugins/optional";
import type { ContentProvider, SiteSettings } from "$lib/server/content/types";

/**
 * The settings the admin shell needs on every navigation, from ONE
 * settings read: the enabled optional plugins (same rules and same
 * fallback as getEnabledPlugins) and the site's own name for the
 * sidebar header.
 */
export async function getShellSettings(
  content: Pick<ContentProvider, "getSettings">,
): Promise<{ enabledPlugins: OptionalPluginSlug[]; siteName: string | null }> {
  try {
    const settings = await content.getSettings();
    return {
      enabledPlugins: normalizeEnabledPlugins(settings.enabledPlugins),
      siteName:
        typeof settings.siteName === "string" && settings.siteName.trim()
          ? settings.siteName.trim()
          : null,
    };
  } catch {
    return { enabledPlugins: [], siteName: null };
  }
}

/**
 * Read the operator's enabled set from site settings.
 *
 * Never throws: a settings read that fails (missing table on a
 * half-migrated install, D1 hiccup) degrades to "nothing optional is
 * enabled" rather than taking every admin page down. Failing CLOSED is
 * the safe direction here — the worst case is a hidden nav group an
 * operator can restore with one click, versus an admin that 500s.
 */
export async function getEnabledPlugins(
  content: Pick<ContentProvider, "getSettings">,
): Promise<OptionalPluginSlug[]> {
  try {
    const settings = await content.getSettings();
    return normalizeEnabledPlugins(settings.enabledPlugins);
  } catch {
    return [];
  }
}

/**
 * Route guard for pages owned by an optional plugin.
 *
 * 404, not 403: while the plugin is off, the route genuinely does not
 * exist for this site, and a bookmarked or guessed /admin/shop/products
 * must not render an empty product list — that empty list IS the data
 * trap #193 was filed about (an editor "fixes" it by creating a product
 * that no storefront reads). A 403 would also leak that the feature is
 * merely switched off, which is a distinction the URL guesser has no
 * business learning.
 */
export async function requirePluginEnabled(
  content: Pick<ContentProvider, "getSettings">,
  slug: string,
): Promise<void> {
  const enabled = await getEnabledPlugins(content);
  if (!isPluginEnabled(slug, enabled)) {
    throw error(404, "Not found");
  }
}

// ─── Storefront gate for the shop plugin (v5.1) ─────────────────────

/**
 * One site-settings read per request, shared by every caller that
 * passes the same `locals`.
 *
 * The storefront layout and a page load run concurrently; both need
 * settings (the layout for the header, the shop gate for the 404), and
 * without this each would issue its own `SELECT * FROM site_settings`.
 * Keyed on `locals` (one object per request) in a WeakMap, so nothing
 * outlives the request and nothing has to be declared on App.Locals.
 *
 * Settings are still read fresh on every request: switching the shop
 * plugin on or off takes effect on the next page view, no redeploy.
 *
 * Never rejects; a failed read resolves to null (callers already treat
 * null as "defaults", and the shop gate treats it as "off").
 */
const requestSettingsReads = new WeakMap<
  object,
  Promise<SiteSettings | null>
>();

export function requestSettings(
  locals: Pick<App.Locals, "content">,
): Promise<SiteSettings | null> {
  const cached = requestSettingsReads.get(locals);
  if (cached) return cached;
  const read = Promise.resolve()
    .then(() => locals.content.getSettings())
    .catch(() => null);
  requestSettingsReads.set(locals, read);
  return read;
}

/** Is the optional shop plugin switched on for this request's site? */
export async function isShopEnabled(
  locals: Pick<App.Locals, "content">,
): Promise<boolean> {
  const settings = await requestSettings(locals);
  return isPluginEnabled(
    "shop",
    normalizeEnabledPlugins(settings?.enabledPlugins),
  );
}

/**
 * Storefront guard for the engine's own shop routes: pages, form
 * actions and /api/shop endpoints. 404 while the shop plugin is off,
 * for the same reason as `requirePluginEnabled`: the route does not
 * exist on a site without a shop, and an empty "Shop" page, a cart that
 * answers 200 or a checkout redirect all read as a broken site.
 *
 * Called at the top of each engine file, NEVER keyed on the URL. Sites
 * replace engine routes with their own files (a company site's own
 * /[locale]/products catalog, say); a hooks prefix check or a
 * products/+layout.server.ts would 404 those custom pages too. A site
 * that replaced the file simply does not have this call in it.
 */
export async function requireShopEnabled(
  locals: Pick<App.Locals, "content">,
): Promise<void> {
  if (!(await isShopEnabled(locals))) {
    throw error(404, "Not found");
  }
}
