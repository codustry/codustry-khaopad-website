import { dbErrorMessage } from "$lib/db-error";
import type { Handle } from "@sveltejs/kit";
import { sequence } from "@sveltejs/kit/hooks";
import { dev } from "$app/environment";
import * as paraglideRuntime from "$lib/paraglide/runtime.js";
import { createAuth, authEnvFrom } from "$lib/server/auth";
import {
  HSTS_VALUE,
  httpsRedirectTarget,
  isBlockedAdminWrite,
} from "$lib/server/auth/guards";
import {
  escapeHtml,
  nullContentPlaceholder,
  nullMediaPlaceholder,
  validatePlatformEnv,
} from "$lib/server/config/platform-status";
import { createContentProvider } from "$lib/server/content";
import { QueryCache } from "$lib/server/content/query/cache";
import { localeFromPathname } from "$lib/i18n";
import { redirectsHook } from "$lib/server/seo/redirects-hook";
import { R2MediaService } from "$lib/server/media";
import { initPlugins } from "$lib/plugins";
import { injectAppHead } from "$lib/server/app-head";
import { discountLinkHook } from "$lib/server/shop/discount-link";
import { attributionHook } from "$lib/server/analytics/attribution-hook";
import { cacheControlFor } from "$lib/server/http/cache-policy";
import {
  TURNSTILE_CSP,
  extendCsp,
  mergeCspAdditions,
} from "$lib/server/http/csp";
import { analyticsPageViewHook } from "$lib/server/analytics/page-view-hook";
import { trackingParamCacheHook } from "$lib/server/http/tracking-params";
import { productCachePurgeHook } from "$lib/server/shop/cache-purge";
import { installParaglideAsyncStorage } from "$lib/server/i18n/paraglide-storage";
import {
  ADMIN_LOCALE_COOKIE,
  resolveAdminLocale,
} from "$lib/i18n/admin-locale";
import {
  SERVER_ADMIN_LOCALES,
  isAdminLocale,
  setAdminLocaleCookie,
} from "$lib/server/i18n/admin-locale";

/**
 * Surface detection hook.
 *
 * Khao Pad is one SvelteKit app serving two surfaces from the same host:
 * the public site at `/*` and the admin CMS at `/admin/*`. We tag every
 * request with `event.locals.surface` so downstream hooks (auth, media,
 * locale) can branch on it without re-parsing the URL.
 *
 * The previous design used host-based routing (`cms.example.com` vs
 * `www.example.com`). That broke on cookieless, single-host deploys
 * (workers.dev, localhost) and contradicted Paraglide's recommendation
 * that private routes live under a path prefix and read locale from
 * cookies. See docs/ARCHITECTURE.md for the migration rationale.
 */
const surfaceHook: Handle = async ({ event, resolve }) => {
  event.locals.surface = isAdminPath(event.url.pathname) ? "admin" : "www";
  // Back-compat: `subdomain` is still read by older hooks. Keep until removed.
  event.locals.subdomain = event.locals.surface;
  return resolve(event);
};

/**
 * Platform bindings hook.
 * Initializes content provider, media service, and locale from Cloudflare bindings.
 */
const bindingsHook: Handle = async ({ event, resolve }) => {
  const env = event.platform?.env;
  const supportedLocales = (env?.SUPPORTED_LOCALES ?? "en,th")
    .split(",")
    .map((s) => s.trim());
  const defaultLocale = env?.DEFAULT_LOCALE ?? "en";
  // Locale resolution differs by surface, deliberately.
  //
  //   (www)   → URL segment. /en/blog vs /th/blog is SEO-visible and
  //             shareable, so the path is the source of truth.
  //   (admin) → its OWN locale, independent of the storefront. The CMS is
  //             locale-prefix-free (prefixing would turn /admin/articles
  //             into /th/admin/articles), so it reads the KP_ADMIN_LOCALE
  //             cookie (path /admin), then Accept-Language, then
  //             ADMIN_DEFAULT_LOCALE (default `th`), then DEFAULT_LOCALE.
  //             The signed-in user's saved preference outranks all of
  //             these; it is applied by `adminUserLocaleHook` once the
  //             session is known.
  //
  // The admin must never read the storefront's PARAGLIDE_LOCALE cookie:
  // it did, and opening the public /en/ site switched the admin to
  // English.
  if (event.locals.surface === "admin") {
    event.locals.locale = resolveAdminLocale({
      cookieLocale: event.cookies.get(ADMIN_LOCALE_COOKIE),
      acceptLanguage: event.request.headers.get("accept-language"),
      adminDefaultLocale: env?.ADMIN_DEFAULT_LOCALE,
      defaultLocale,
      available: SERVER_ADMIN_LOCALES,
    });
  } else {
    event.locals.locale = localeFromPathname(
      event.url.pathname,
      supportedLocales,
      defaultLocale,
    );
  }

  const validation = validatePlatformEnv(env);

  if (!validation.ok) {
    event.locals.platformReady = false;
    event.locals.configurationError = validation.message;
    event.locals.configurationMissing = validation.missing;
    event.locals.content = nullContentPlaceholder();
    event.locals.media = nullMediaPlaceholder();
    return resolve(event, {
      transformPageChunk: ({ html }) =>
        injectAppHead(html.replace("%lang%", event.locals.locale)),
    });
  }

  try {
    // `platform.context` carries the Worker execution context; passing
    // it lets cache invalidation outlive the response (Phase 1, #68).
    event.locals.content = createContentProvider(env!, event.platform?.context);

    const mediaBaseUrl =
      event.locals.subdomain === "admin"
        ? `${env!.CMS_SITE_URL}/api/media`
        : `${env!.PUBLIC_SITE_URL}/api/media`;
    event.locals.media = new R2MediaService(
      env!.DB,
      env!.MEDIA_BUCKET,
      mediaBaseUrl,
      // Media is a populate target (articles.coverMedia), so a media
      // write has to drop cached article payloads that embedded it.
      () => {
        if (!env!.CONTENT_CACHE) return;
        const pending = new QueryCache(env!.CONTENT_CACHE).invalidateMany([
          "media",
          "articles",
        ]);
        if (event.platform?.context?.waitUntil) {
          event.platform.context.waitUntil(pending);
        } else {
          void pending;
        }
      },
      {
        keyPrefix: env!.MEDIA_KEY_PREFIX,
        cdnBaseUrl: env!.MEDIA_PUBLIC_BASE_URL,
      },
    );
    event.locals.platformReady = true;
    event.locals.configurationError = null;
    event.locals.configurationMissing = [];
  } catch (err) {
    const msg = dbErrorMessage(err);
    event.locals.platformReady = false;
    event.locals.configurationError = `Failed to initialize services: ${msg}`;
    event.locals.configurationMissing = ["initialization"];
    event.locals.content = nullContentPlaceholder();
    event.locals.media = nullMediaPlaceholder();
  }

  return resolve(event, {
    transformPageChunk: ({ html }) =>
      injectAppHead(html.replace("%lang%", event.locals.locale)),
  });
};

function isConfigurationCheckExempt(pathname: string): boolean {
  if (pathname.startsWith("/@")) return true;
  if (pathname.startsWith("/node_modules/")) return true;
  if (pathname.startsWith("/.svelte-kit/")) return true;
  if (pathname.startsWith("/src/")) return true;
  if (pathname.startsWith("/_app/")) return true;
  if (pathname === "/favicon.png") return true;
  return false;
}

function configurationErrorPayload(locals: App.Locals) {
  return {
    error: "configuration_required",
    message: locals.configurationError ?? "Application is not configured.",
    missing: locals.configurationMissing,
  };
}

function configurationErrorHtml(locals: App.Locals): string {
  const body = escapeHtml(
    locals.configurationError ?? "Application is not configured.",
  );
  const missing = locals.configurationMissing
    .map((m) => escapeHtml(m))
    .join(", ");
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<title>Configuration required</title>
<style>
body{font-family:system-ui,sans-serif;max-width:36rem;margin:3rem auto;padding:0 1.5rem;line-height:1.5;color:#1a1a1a;background:#fafafa}
h1{font-size:1.25rem;margin:0 0 1rem}
p{margin:0 0 1rem}
code,pre{font-size:0.85rem;background:#eee;padding:0.2em 0.4em;border-radius:4px}
pre{white-space:pre-wrap;padding:1rem}
</style>
</head>
<body>
<h1>Configuration required</h1>
<p>${body}</p>
<p><strong>Missing or invalid:</strong> ${missing || "(none listed)"}</p>
</body>
</html>`;
}

const configurationGuardHook: Handle = async ({ event, resolve }) => {
  if (
    event.locals.platformReady ||
    isConfigurationCheckExempt(event.url.pathname)
  ) {
    return resolve(event);
  }

  const wantsJson =
    event.request.headers.get("accept")?.includes("application/json") ||
    event.url.pathname.startsWith("/api/");

  if (wantsJson) {
    return new Response(
      JSON.stringify(configurationErrorPayload(event.locals)),
      {
        status: 503,
        headers: { "Content-Type": "application/json; charset=utf-8" },
      },
    );
  }

  return new Response(configurationErrorHtml(event.locals), {
    status: 503,
    headers: { "Content-Type": "text/html; charset=utf-8" },
  });
};

let paraglideAsyncStorageInstalled = false;

function ensureParaglideAsyncStorage(): void {
  if (paraglideAsyncStorageInstalled) return;
  paraglideAsyncStorageInstalled = true;
  installParaglideAsyncStorage(paraglideRuntime);
}

/**
 * Paraglide SSR: `getLocale()` reads AsyncLocalStorage from middleware; without it, cookie
 * can win and English stays stuck after switching. We set locale from `event.locals.locale`
 * (same as URL) and keep SvelteKit’s URL unchanged (no de-localization).
 */
const paraglideLocaleHook: Handle = async ({ event, resolve }) => {
  ensureParaglideAsyncStorage();
  const locale = event.locals
    .locale as import("$lib/paraglide/runtime.js").Locale;
  return paraglideRuntime.serverAsyncLocalStorage!.run(
    {
      locale,
      origin: event.url.origin,
    },
    () => resolve(event),
  );
};

/**
 * Auth hook.
 * Resolves the current user session from Better Auth cookies.
 */
const authHook: Handle = async ({ event, resolve }) => {
  const env = event.platform?.env;
  if (!env || !event.locals.platformReady) {
    event.locals.user = null;
    event.locals.session = null;
    return resolve(event);
  }

  const auth = createAuth(env.DB, authEnvFrom(env));

  // Resolve session from request cookies. Wrap defensively: getSession
  // can throw if the cookie is malformed or if a session-refresh write
  // fails, and we don't want every page to 500 over auth lookup.
  let session: Awaited<ReturnType<typeof auth.api.getSession>>;
  try {
    session = await auth.api.getSession({
      headers: event.request.headers,
    });
  } catch {
    session = null;
  }

  if (session) {
    event.locals.user = session.user as unknown as App.Locals["user"];
    event.locals.session = session.session as unknown as App.Locals["session"];
  } else {
    event.locals.user = null;
    event.locals.session = null;
  }

  return resolve(event);
};

/**
 * Admin locale, step 1 of the precedence: the signed-in user's saved
 * preference (`users.admin_locale`, set in Admin → Profile or by the
 * header language menu).
 *
 * Runs after `authHook` because it needs the session; `bindingsHook` has
 * already resolved the cookie / Accept-Language / default steps. When the
 * preference differs it re-enters Paraglide's AsyncLocalStorage with the
 * new locale (a nested `run` shadows the outer frame), and it re-syncs
 * the KP_ADMIN_LOCALE cookie so the client-side strategy agrees with the
 * server render after hydration.
 */
const adminUserLocaleHook: Handle = async ({ event, resolve }) => {
  if (event.locals.surface !== "admin") return resolve(event);
  const preferred = event.locals.user?.adminLocale;
  if (!isAdminLocale(preferred)) return resolve(event);
  if (event.cookies.get(ADMIN_LOCALE_COOKIE) !== preferred) {
    setAdminLocaleCookie(event.cookies, preferred);
  }
  if (preferred === event.locals.locale) return resolve(event);
  event.locals.locale = preferred;
  ensureParaglideAsyncStorage();
  return paraglideRuntime.serverAsyncLocalStorage!.run(
    {
      locale: preferred as import("$lib/paraglide/runtime.js").Locale,
      origin: event.url.origin,
    },
    () => resolve(event),
  );
};

// ─── Route classification helpers ────────────────────────

/**
 * Returns true if the request targets the admin surface (`/admin/*`).
 * Single source of truth — used by every hook that needs to branch on surface.
 */
function isAdminPath(path: string): boolean {
  return path === "/admin" || path.startsWith("/admin/");
}

/**
 * Cache-control hook.
 *
 * The whole policy, and the contract it implements, lives in
 * `$lib/server/http/cache-policy.ts` (unit-tested there). In short:
 *
 * - /admin/*                   → no-store
 * - status >= 400              → no-store (never replay a failure)
 * - response sets a cookie     → private, no-store
 * - shop funnel, /api/*        → no-store (per-visitor state, #146)
 * - /api/media/* (2xx)         → public, max-age=86400, swr=604800
 * - request carries a consent / cart / session cookie, or a signed-in
 *   user                       → private, no-store
 * - /blog/[slug]               → public, max-age=120, s-maxage=600
 * - everything else            → public, max-age=60, s-maxage=300
 *
 * adapter-cloudflare stores every public response in `caches.default`
 * keyed by URL only and serves it before any hook runs, so a public
 * response must never carry one visitor's state.
 */
const cacheHook: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);
  const value = cacheControlFor({
    path: event.url.pathname,
    status: response.status,
    cookieHeader: event.request.headers.get("cookie"),
    signedIn: !!event.locals.user,
    setsCookie: response.headers.has("set-cookie"),
    existing: response.headers.get("cache-control"),
  });
  if (value === null) return response;
  try {
    response.headers.set("cache-control", value);
    return response;
  } catch {
    // Immutable headers (a Response passed through from fetch()).
    const copy = new Response(response.body, response);
    copy.headers.set("cache-control", value);
    return copy;
  }
};

/**
 * Security headers hook.
 *
 * The real threat model on a same-host admin (`/admin` on the same origin
 * as public content) is stored-XSS in user-generated content exfiltrating
 * the admin session cookie. HttpOnly on the cookie blocks the primary
 * `document.cookie` vector; CSP closes off script injection at the source.
 *
 * The CSP itself is defined in svelte.config.js (`kit.csp`), NOT here.
 * SvelteKit must own it so it can nonce its own inline hydration
 * bootstrap. This file previously set `script-src 'self'` by hand on the
 * reasoning that "public HTML never legitimately needs inline JS" — but
 * SvelteKit's bootstrap IS inline JS on every page, so the browser
 * refused it and the entire app shipped as inert HTML.
 *
 * `csp.mode: "auto"` keeps the policy strict (nonce per response, hashes
 * where prerendered) rather than resorting to 'unsafe-inline', which
 * would reopen the stored-XSS hole this policy exists to close.
 *
 * Same-origin defenses beyond CSP:
 * - `X-Content-Type-Options: nosniff` — kills MIME sniffing attacks
 * - `Referrer-Policy: strict-origin-when-cross-origin` — narrows leakage
 * - `Permissions-Policy` — denies sensor/camera/mic access we never use
 * - `Strict-Transport-Security` — set here on every https response.
 *   Cloudflare only adds HSTS when it is switched on in the zone's
 *   SSL/TLS settings, so the Worker must not assume it. One year with
 *   includeSubDomains; no `preload` (a one-way commitment each deployer
 *   should opt into deliberately). Plain-http requests never get this
 *   far: `httpsRedirectHook` sends them to https first.
 * - Runtime third-party origins (Web Analytics, Turnstile) are appended
 *   to the generated CSP below, only when configured
 */
const SECURITY_HEADERS_STATIC: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=(), payment=()",
  "X-Frame-Options": "DENY",
};

const securityHeadersHook: Handle = async ({ event, resolve }) => {
  const response = await resolve(event);

  for (const [name, value] of Object.entries(SECURITY_HEADERS_STATIC)) {
    if (!response.headers.has(name)) response.headers.set(name, value);
  }
  // Browsers ignore HSTS received over plain http, so only send it on
  // https (which also keeps it off http://localhost in dev).
  if (
    event.url.protocol === "https:" &&
    !response.headers.has("Strict-Transport-Security")
  ) {
    response.headers.set("Strict-Transport-Security", HSTS_VALUE);
  }

  // Keep non-production workers out of search indexes (#145).
  //
  // robots.txt alone is not enough for two reasons the reporter hit in
  // sequence on a real staging worker:
  //  1. It only limits *crawling*; a Disallowed URL can still be indexed
  //     from external links.
  //  2. Cloudflare's managed "Content Signals" prepends its own
  //     `User-agent: * / Allow: /` block to robots.txt, and Google's
  //     tie-break between equal-length Allow and Disallow prefers Allow —
  //     silently neutralizing the origin's `Disallow: /`.
  // The header forbids indexing at the response level, which nothing in
  // front of the Worker rewrites. Deliberately fail-closed: an unset
  // WORKERS_ENV is treated as non-production, because a var the operator
  // must remember in order to be safe isn't a safeguard.
  const workersEnv =
    (event.platform?.env as { WORKERS_ENV?: string } | undefined)
      ?.WORKERS_ENV ?? "";
  if (workersEnv !== "production") {
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
  }

  // Runtime-configured third-party origins (Web Analytics beacon,
  // Turnstile) are appended to SvelteKit's policy only when configured,
  // so a stock install keeps the strict build-time CSP.
  const csp = response.headers.get("content-security-policy");
  if (csp) {
    const additions = mergeCspAdditions(
      event.locals.cspAdditions,
      event.platform?.env?.TURNSTILE_SITE_KEY ? TURNSTILE_CSP : null,
    );
    if (additions) {
      response.headers.set(
        "content-security-policy",
        extendCsp(csp, additions),
      );
    }
  }

  // NOTE: the CSP is deliberately NOT set here. SvelteKit generates it
  // (svelte.config.js `kit.csp`) so it can attach a nonce to its own
  // inline hydration bootstrap. A hand-written policy here would clobber
  // that nonce — which is exactly what the previous `script-src 'self'`
  // did: the browser refused the bootstrap, hydration never ran, and the
  // whole app was served as inert HTML with non-functioning forms.

  return response;
};

/**
 * Plugin init hook.
 *
 * Calls each plugin's optional `onInit(ctx)` hook once per Worker
 * cold start. Most plugins don't need this — sidebar nav / webhook
 * event registration happens at module load (see
 * `$lib/plugins/registrations`). `onInit` is reserved for plugins
 * that need `env` at first-request time (e.g. warming a KV cache,
 * conditional seeding).
 *
 * Idempotent: safe to call from every request; only runs once per
 * isolate. Skipped when platform is not ready.
 */
const pluginInitHook: Handle = async ({ event, resolve }) => {
  const env = event.platform?.env;
  if (env && event.locals.platformReady) {
    await initPlugins({ env });
  }
  return resolve(event);
};

/**
 * HTTPS redirect. A request that reaches the Worker over plain http
 * (Cloudflare's "Always Use HTTPS" off, a workers.dev route) is sent to
 * the https URL with a 301 before any session cookie is read. Skipped in
 * `vite dev` and for local / IP-literal hosts (`wrangler dev`).
 */
const httpsRedirectHook: Handle = async ({ event, resolve }) => {
  const target = httpsRedirectTarget(event.url, dev);
  if (target) {
    return new Response(null, {
      status: 301,
      headers: { Location: target, "Cache-Control": "no-store" },
    });
  }
  return resolve(event);
};

/**
 * Admin write guard — backstop for form actions.
 *
 * The admin layout's staff gate runs in `load`, which SvelteKit does NOT
 * run before a form action. So any non-GET request to /admin/* needs a
 * staff session here, except the pre-auth pages (login, signup, password
 * reset, invitation accept). Every action still carries its own role
 * check; this only stops an action that forgot one from being reachable
 * by a customer or anonymous session. Placed after authHook (needs
 * `locals.user`) and inside cacheHook/securityHeadersHook so the 403
 * still gets `no-store` and the security headers.
 */
const adminWriteGuardHook: Handle = async ({ event, resolve }) => {
  if (
    isBlockedAdminWrite(
      event.request.method,
      event.url.pathname,
      event.locals.user,
    )
  ) {
    return new Response("Forbidden", {
      status: 403,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
  return resolve(event);
};

export const handle = sequence(
  httpsRedirectHook,
  surfaceHook,
  bindingsHook,
  configurationGuardHook,
  // Opens change tracking for write requests; purges cached product and
  // collection pages after a successful write ($lib/server/shop/cache-purge).
  productCachePurgeHook,
  pluginInitHook,
  paraglideLocaleHook,
  discountLinkHook,
  attributionHook,
  authHook,
  adminUserLocaleHook,
  cacheHook,
  securityHeadersHook,
  adminWriteGuardHook,
  // Acts only on a public 404: redirect rows, else the 404 log.
  redirectsHook,
  analyticsPageViewHook,
  // Innermost so the page-view hook above still records ad clicks
  // answered from the cache ($lib/server/http/tracking-params).
  trackingParamCacheHook,
);
