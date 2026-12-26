/**
 * Deployment home data loader — the data half of `setChrome({ home })`.
 *
 * `setChrome({ home })` lets a deployment replace the homepage BODY, but the
 * route and its load stay engine-owned. A deployment whose homepage is
 * CMS-driven (a registry `single` with hero slides, logo walls, sections…)
 * still needs that data server-rendered. Editing the engine load for it
 * conflicts on every upstream merge, so this registry is the seam instead:
 * register one function, and the engine home load awaits it and hands the
 * result to the home component as `data.deployment`.
 *
 * WHY IT LIVES UNDER `$lib/server` (unlike the chrome registry)
 *
 * A loader reads the CMS — `createRegistryQuery(platform.env)` and friends —
 * which is server-only code. `registrations.ts` (where `setChrome` is called)
 * is bundled into the storefront client too, so registering from there would
 * drag server modules into the browser graph and SvelteKit's guard would
 * refuse the build. The loader therefore registers from a `.server.ts` file:
 * `src/lib/deployment/home-loader.server.ts` is picked up automatically by
 * `./deployment-entry.ts`; no engine file needs editing. The home component
 * only ever sees the loader's RETURN VALUE, which crosses to the client as
 * ordinary page data, so SSR and hydration stay consistent.
 *
 * SEMANTICS
 *
 * - Result is namespaced under `data.deployment`; it can never overwrite an
 *   engine key (`locale`, `seo`, `hero`, …). SEO stays engine-owned.
 * - A throwing/rejecting loader is logged and yields `deployment: null`, so a
 *   CMS hiccup degrades the deployment's section instead of 500-ing the home
 *   page. The home component must handle `null` (fall back to static copy).
 * - No loader registered → the key is absent and the load's shape is exactly
 *   what it was before this seam existed.
 *
 * `var`, deliberately — not `let`; same TDZ reasoning as `setChrome` in
 * `$lib/components/www/chrome.ts` (a bundler may hoist the registering call
 * above this declaration, and `let` would throw on every request).
 */
import type { Cookies } from "@sveltejs/kit";

export type HomeLoaderContext = {
  locale: string;
  url: URL;
  platform: App.Platform | undefined;
  /** Request locals — `locals.content` is the engine content provider. */
  locals: App.Locals;
  cookies: Cookies;
};

export type HomeLoader = (
  ctx: HomeLoaderContext,
) => Promise<Record<string, unknown>> | Record<string, unknown>;

// eslint-disable-next-line no-var
var _homeLoader: HomeLoader | undefined;

/**
 * Register the deployment home loader. Call once at module load from
 * `src/lib/deployment/home-loader.server.ts`. A later call replaces the
 * earlier one.
 */
export const setHomeLoader = (loader: HomeLoader): void => {
  _homeLoader = loader;
};

/** Read the registered loader, if any. */
export const getHomeLoader = (): HomeLoader | undefined => _homeLoader;

/**
 * Run the registered loader for the engine home load. Returns `{}` when none
 * is registered (key absent) and `{ deployment }` otherwise — `null` when the
 * loader failed. Never throws.
 */
export const runHomeLoader = async (
  ctx: HomeLoaderContext,
): Promise<{ deployment?: Record<string, unknown> | null }> => {
  const loader = _homeLoader;
  if (!loader) return {};
  try {
    return { deployment: await loader(ctx) };
  } catch (err) {
    console.error("[home-loader] deployment home loader failed", err);
    return { deployment: null };
  }
};

/** Test seam. Not for application code. */
export const __resetHomeLoaderForTests = (): void => {
  _homeLoader = undefined;
};
