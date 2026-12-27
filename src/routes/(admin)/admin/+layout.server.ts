import { error, redirect } from "@sveltejs/kit";
import { hasRole } from "$lib/server/auth/permissions";
import { isPluginEnabled } from "$lib/plugins/optional";
import { getShellSettings } from "$lib/server/plugins/enabled";
import { loadNavCounts } from "$lib/server/admin/nav-counts";
import type { LayoutServerLoad } from "./$types";

export const load: LayoutServerLoad = async ({ locals, url, platform }) => {
  // Routes that render their own layout (no sidebar) and don't require auth.
  // The reset pages MUST be here: they are reached by people who cannot
  // sign in, so gating them behind a session would redirect the only
  // users they exist for straight back to the login form they are
  // locked out of.
  const PUBLIC_CMS_PATHS = [
    "/admin/login",
    "/admin/signup",
    "/admin/forgot-password",
    "/admin/reset-password",
  ];
  const isPublicCms =
    PUBLIC_CMS_PATHS.includes(url.pathname) ||
    url.pathname.startsWith("/admin/invite/");

  if (isPublicCms) {
    // Login/signup render without the shell, so they need no nav gate.
    // They still name the site (tab title, brand): a deployment that
    // sets its site name never shows the engine's name, signed in or
    // not. getShellSettings never throws and falls back to null.
    const { siteName } = await getShellSettings(locals.content);
    return {
      user: locals.user,
      enabledPlugins: [],
      siteName,
      navCounts: {},
    };
  }

  // Redirect to login if not authenticated
  if (!locals.user) {
    // An MCP client's consent screen must survive the sign-in detour.
    if (url.pathname.startsWith("/admin/oauth/")) {
      throw redirect(
        302,
        `/admin/login?next=${encodeURIComponent(url.pathname + url.search)}`,
      );
    }
    throw redirect(302, "/admin/login");
  }

  // Staff only (v3.17 D1): customer accounts share the auth stack with
  // the CMS but must never enter it. `author` is the weakest staff
  // role; `customer` ranks below it, so this 403s exactly the shopper
  // sessions minted by the email-OTP sign-in. A hard 403 (not a login
  // redirect) — the customer IS signed in, just not privileged.
  if (!hasRole(locals.user, "author")) {
    throw error(403, "This area is for staff accounts.");
  }

  // #193: the opt-in plugin set, resolved ONCE per admin navigation and
  // handed to the sidebar + command palette.
  //
  // Why here rather than at registration time: nav registration runs at
  // module load in both bundles and cannot await D1. Passing the set
  // down as layout data is what keeps SSR and hydration in agreement —
  // the client filters the same static registry with the same array
  // that rendered the server HTML, so there is no flash of a nav group
  // that is about to disappear, and no hydration mismatch.
  //
  // The same settings read also gives the sidebar the site's own name
  // (an operator with two sites can tell which one is open), so this is
  // still one read, as getEnabledPlugins() was.
  // (getShellSettings applies getEnabledPlugins' rules and fallback.)
  const { enabledPlugins, siteName } = await getShellSettings(locals.content);

  // Sidebar count badges (pending comments / reviews, orders to fulfil
  // or owing a refund).
  // Cached and time-boxed inside; never throws.
  const navCounts = await loadNavCounts(platform?.env?.DB, locals.user, {
    shop: isPluginEnabled("shop", enabledPlugins),
  });

  return {
    user: locals.user,
    enabledPlugins,
    siteName,
    navCounts,
  };
};
