/// <reference types="@sveltejs/kit" />
/// <reference types="@cloudflare/workers-types" />

declare global {
  namespace App {
    interface Error {
      message: string;
      code?: string;
    }

    interface Locals {
      /**
       * Which surface the request is hitting.
       * "admin" for `/admin/*`, "www" for everything else (public).
       */
      surface: "www" | "admin";
      /** @deprecated Use `surface`. Kept as alias during the v1.1 migration. */
      subdomain: "www" | "admin";
      /** Current locale for the request */
      locale: string;
      /** True when D1/R2 and required secrets are present and services were constructed */
      platformReady: boolean;
      /** Human-readable reason when `platformReady` is false */
      configurationError: string | null;
      /** Missing binding / var names when `platformReady` is false */
      configurationMissing: string[];
      /** Content provider instance (only when `platformReady`) */
      content: import("$lib/server/content/types").ContentProvider;
      /** Media service instance (only when `platformReady`) */
      media: import("$lib/server/media/types").MediaService;
      /** Authenticated user (null if not logged in) */
      user: import("$lib/server/auth/types").AuthUser | null;
      /** Auth session (null if not logged in) */
      session: import("$lib/server/auth/types").AuthSession | null;
      /**
       * Extra CSP sources this response needs (e.g. the Cloudflare Web
       * Analytics beacon when a token is configured). Set by a load
       * function; merged into SvelteKit's policy by the security
       * headers hook. See $lib/server/http/csp.ts.
       */
      cspAdditions?: import("$lib/server/http/csp").CspAdditions;
    }

    interface Platform {
      /**
       * Worker execution context, supplied by
       * @sveltejs/adapter-cloudflare. `waitUntil` keeps background work
       * (e.g. cache invalidation after a write) alive past the
       * response, which the isolate would otherwise be free to cancel.
       * Optional because it is absent under `vite dev` without
       * bindings.
       */
      context?: {
        waitUntil(promise: Promise<unknown>): void;
      };
      env: {
        DB: D1Database;
        MEDIA_BUCKET: R2Bucket;
        CONTENT_CACHE: KVNamespace;
        /**
         * Cloudflare Workers rate-limiting binding guarding credential
         * endpoints (#182). Optional: absent in plain vite dev and in forks
         * that have not added it — the guard fails open and Better Auth's
         * KV-backed limiter remains underneath.
         */
        AUTH_RATE_LIMITER?: import("$lib/server/auth/rate-limit-guard").RateLimitBinding;
        /**
         * Optional per-IP limiter for the public analytics beacon
         * (POST /api/analytics/track). Absent = no beacon rate limit;
         * the body cap and event whitelist still apply.
         */
        ANALYTICS_RATE_LIMITER?: import("$lib/server/auth/rate-limit-guard").RateLimitBinding;
        /**
         * Optional. Absolute base URL of an R2 bucket custom domain
         * (e.g. https://cdn.example.com). When set, media URLs resolve to
         * `${MEDIA_PUBLIC_BASE_URL}/${r2Key}` and `/api/media/<id>` 302s there.
         */
        MEDIA_PUBLIC_BASE_URL?: string;
        /** Optional. Prefix for NEW R2 object keys, e.g. "website/". */
        MEDIA_KEY_PREFIX?: string;
        SUPPORTED_LOCALES: string;
        DEFAULT_LOCALE: string;
        /**
         * Optional. Admin UI language when the user has no saved
         * preference, no KP_ADMIN_LOCALE cookie, and the browser's
         * Accept-Language names no admin locale. Default `th`. Must be a
         * compiled locale whose admin strings are at least 98% translated;
         * otherwise DEFAULT_LOCALE is used. See docs/I18N.md.
         */
        ADMIN_DEFAULT_LOCALE?: string;
        PUBLIC_SITE_URL: string;
        CMS_SITE_URL: string;
        BETTER_AUTH_SECRET: string;
        BETTER_AUTH_URL: string;
        /**
         * Tonbab People public careers feed. Absent = the careers page
         * renders its "no openings" state instead of 500ing.
         * Dev: https://dev.app.tonbab.com/v1/public/careers/codustry/jobs
         * Prod: https://api.tonbab.com/v1/public/careers/codustry/jobs
         */
        CAREERS_API_URL?: string;
        // ─── @khaopad/plugin-shop (optional) ───────────────
        // Present when the shop plugin's payment adapter is configured.
        // Absent when the shop is running in browse-only mode (no checkout).
        BEAM_MERCHANT_ID?: string;
        BEAM_API_KEY?: string;
        BEAM_WEBHOOK_SECRET?: string;
        BEAM_BASE_URL?: string;
        /**
         * Optional private R2 bucket for transfer-slip images (PDPA).
         * Absent = slips go to MEDIA_BUCKET under `private/slips/`, but
         * only while MEDIA_PUBLIC_BASE_URL is unset (a public custom
         * domain would expose every key in that bucket); otherwise slip
         * uploads are switched off until this binding exists.
         */
        SLIP_BUCKET?: R2Bucket;
        /** Slip verification: easyslip | thunder | slipok (secret registry). */
        SLIP_VERIFY_PROVIDER?: string;
        SLIP_VERIFY_API_KEY?: string;
        /** SlipOK only: the branch id. */
        SLIP_VERIFY_BRANCH_ID?: string;
        /**
         * Shared secret for /api/shop/cron/sweep, /api/webhooks/cron/retry
         * and /api/telemetry/cron.
         * A secret (`wrangler secret put CRON_SECRET --env <env>`, or
         * .dev.vars locally), never a wrangler.toml [vars] entry. Callers
         * send it as the `X-Cron-Secret` header. Absent = endpoints 401.
         */
        CRON_SECRET?: string;
        /**
         * Server-side conversions (consent-gated pixels). Worker
         * secrets, never [vars]: see docs/DEPLOYMENT.md. Each is
         * optional; a destination without its secret sends nothing.
         */
        META_CAPI_TOKEN?: string;
        /** Optional: Meta "Test events" code while setting up. */
        META_TEST_EVENT_CODE?: string;
        /** Optional Graph API version override (default in conversions.ts). */
        META_GRAPH_VERSION?: string;
        TIKTOK_EVENTS_TOKEN?: string;
        GA4_API_SECRET?: string;
        /**
         * IndexNow key (8–128 of a-z A-Z 0-9 -). Not a secret: it is
         * served at /indexnow-key.txt. Set = /api/seo/cron/indexnow
         * submits changed URLs; absent = IndexNow off.
         */
        INDEXNOW_KEY?: string;
        /**
         * Resend API key + verified sender for order receipt emails.
         * Absent = checkout still succeeds, customer just doesn't
         * receive a receipt (they can lookup via /order/[number]).
         * Same provider as v2.0b newsletter.
         */
        RESEND_API_KEY?: string;
        RESEND_FROM?: string;
        /**
         * Shop: "true" lets a cart of `requiresShipping` goods check out
         * without a shipping address (pickup-only stores). Default: an
         * address is required whenever a line ships.
         */
        SHOP_SHIPPING_ADDRESS_OPTIONAL?: string;
        /** "true" when the zone has Cloudflare Image Transformations (resized shop images). */
        IMAGE_TRANSFORMS?: string;
        /**
         * Shop: hours an unpaid order may sit with no activity (creation
         * or the last charge) before the sweep cancels it, releasing its
         * stock hold and reserved discount use. Default 48; "0" disables.
         */
        SHOP_PENDING_ORDER_EXPIRY_HOURS?: string;
        /**
         * "off" disables the D1 rate limiter on the public shop endpoints
         * (order lookup / email proofs, discount codes, checkout start and
         * pay, back-in-stock). On by default.
         */
        SHOP_RATE_LIMITS?: string;
        /**
         * "off" makes back-in-stock signups single opt-in (no
         * confirmation mail). Double opt-in by default.
         */
        SHOP_BIS_DOUBLE_OPT_IN?: string;
        /**
         * "on" enables abandoned-checkout recovery emails from the cron
         * sweep. Off by default.
         */
        SHOP_ABANDONED_CART_EMAILS?: string;
        // ─── @khaopad/plugin-careers (optional) ────────────
        /**
         * Public ATS job feed URL (Tonbab People shape). Absent =
         * /{locale}/careers 404s and the nav entry hides, so an
         * install that never configured careers behaves as if the
         * feature does not exist. See src/plugins/careers/README.md.
         */
        CAREERS_FEED_URL?: string;
        // ─── Cloudflare Turnstile (optional) ───────────────
        /**
         * When TURNSTILE_SECRET_KEY is set, POST /api/forms/[key]
         * requires a valid `cf-turnstile-response` token (verified with
         * Cloudflare's siteverify API). TURNSTILE_SITE_KEY, when set,
         * adds the widget's origins to the CSP of every page. See
         * docs/security.md.
         */
        TURNSTILE_SECRET_KEY?: string;
        TURNSTILE_SITE_KEY?: string;
        // ─── One-click engine update (optional) ────────────
        /**
         * GitHub App credentials for /admin/settings/updates. The three
         * KHAOPAD_UPDATER_* ids/keys are Worker secrets; the repo and
         * staging URL are [vars]. Absent = the page shows available
         * releases with manual instructions only. See docs/UPDATING.md.
         */
        KHAOPAD_UPDATER_APP_ID?: string;
        KHAOPAD_UPDATER_PRIVATE_KEY?: string;
        KHAOPAD_UPDATER_INSTALLATION_ID?: string;
        /** `owner/name` of the site's own repository. */
        KHAOPAD_UPDATER_REPO?: string;
        /** Optional https origin of the staging Worker, linked after Prepare. */
        KHAOPAD_UPDATER_STAGING_URL?: string;
      };
    }
  }
}

export {};
