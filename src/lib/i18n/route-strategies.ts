/**
 * Paraglide route-level strategy overrides (used by vite.config.ts).
 *
 * `/admin/*` resolves its UI locale from the PARAGLIDE_LOCALE cookie,
 * never from the URL: the admin has no `/th` prefix, so the `url`
 * strategy would always answer "en".
 */
export const ADMIN_ROUTE_STRATEGIES: {
  match: string;
  strategy: ("cookie" | "baseLocale")[];
}[] = [
  { match: "/admin", strategy: ["cookie", "baseLocale"] },
  { match: "/admin/:path(.*)?", strategy: ["cookie", "baseLocale"] },
];
