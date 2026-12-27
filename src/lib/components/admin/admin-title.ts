/**
 * Admin brand and tab titles.
 *
 * The admin chrome (sidebar logo, tab titles, sign-in screens) names the
 * site, not the engine. Order of preference:
 *
 *  1. `settings.siteName`, which the admin layout loads as `siteName`;
 *  2. the deployment's `cms_app_name` message (a deployment overrides it
 *     in its own catalogue);
 *  3. "Khao Pad".
 *
 * A deployment that sets its site name therefore never shows "Khao Pad"
 * in the admin chrome. Text that names the engine itself (the updater)
 * keeps saying Khao Pad on purpose.
 */
import { page } from "$app/state";
import * as m from "$lib/paraglide/messages";

export const ENGINE_NAME = "Khao Pad";

/** `siteName` from the current page's layout data, if any. */
function currentSiteName(): string | null {
  try {
    const value = (page.data as { siteName?: unknown } | undefined)?.siteName;
    return typeof value === "string" ? value : null;
  } catch {
    // Outside a component (unit tests): no page state.
    return null;
  }
}

/**
 * The name shown in the admin chrome. Without an argument it reads
 * `siteName` from the current page's layout data.
 */
export function adminBrand(
  siteName: string | null | undefined = currentSiteName(),
): string {
  const own = typeof siteName === "string" ? siteName.trim() : "";
  if (own) return own;
  const app = m.cms_app_name().trim();
  return app || ENGINE_NAME;
}

/**
 * A tab title: the given parts, then the brand, joined by " — ".
 * Empty parts are dropped. Call it from markup (`<title>`), where the
 * page state is available.
 */
export function adminTitle(
  ...parts: Array<string | number | null | undefined>
): string {
  const kept = parts
    .map((p) => (p === null || p === undefined ? "" : String(p).trim()))
    .filter(Boolean);
  return [...kept, adminBrand()].join(" — ");
}
