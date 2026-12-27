import { ADMIN_COOKIE_STRATEGY } from "./admin-locale";

/**
 * Paraglide route-level strategy overrides (used by vite.config.ts).
 *
 * `/admin/*` resolves its UI locale from its own `KP_ADMIN_LOCALE`
 * cookie (the `custom-adminCookie` strategy, registered by
 * `admin-locale-client.ts`), never from the URL or the storefront's
 * `PARAGLIDE_LOCALE` cookie. The admin has no `/th` prefix, so the `url`
 * strategy would always answer "en"; and sharing the storefront cookie
 * let a visit to `/en/` switch the admin to English.
 */
export const ADMIN_ROUTE_STRATEGIES: {
  match: string;
  strategy: (typeof ADMIN_COOKIE_STRATEGY | "baseLocale")[];
}[] = [
  { match: "/admin", strategy: [ADMIN_COOKIE_STRATEGY, "baseLocale"] },
  {
    match: "/admin/:path(.*)?",
    strategy: [ADMIN_COOKIE_STRATEGY, "baseLocale"],
  },
];
