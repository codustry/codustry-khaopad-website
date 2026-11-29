import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { emailOTP } from "better-auth/plugins";
import { drizzle } from "drizzle-orm/d1";
import * as schema from "../content/schema";
import { createKvRateLimitStorage } from "./kv-rate-limit";
import { sendSignInOtpEmail } from "./otp-email";
import { sendResetPasswordEmail } from "./reset-email";
import { claimResetSlot, emailThrottleKey } from "./reset-throttle";

/**
 * D1 + Better Auth date binding workaround.
 *
 * Better Auth's adapter factory passes JS Date objects directly to the
 * Drizzle driver for any field declared as `type: "date"` (e.g.
 * `createdAt`, `updatedAt`, `expiresAt`). Cloudflare D1's binding layer
 * only accepts string / number / boolean / null / Uint8Array — it rejects
 * Date with `D1_TYPE_ERROR: Type 'object' not supported`.
 *
 * `databaseHooks` won't help here because the transform layer runs AFTER
 * hooks and converts ISO strings back to Date objects (see
 * @better-auth/core/db/adapter/factory.mjs `transformInput`).
 *
 * The fix: proxy the D1 database so `prepare(sql).bind(...args)` swaps
 * any Date in `args` for its ISO string form before Cloudflare sees it.
 * Same effect for `D1PreparedStatement.bind`.
 */
function wrapD1ForDates(d1: D1Database): D1Database {
  const coerce = (v: unknown): unknown =>
    v instanceof Date ? v.toISOString() : v;

  return new Proxy(d1, {
    get(target, prop, receiver) {
      const original = Reflect.get(target, prop, receiver);
      if (prop !== "prepare" || typeof original !== "function") return original;
      return (sql: string) => {
        const stmt = original.call(target, sql);
        return new Proxy(stmt, {
          get(stmtTarget, stmtProp) {
            const inner = Reflect.get(stmtTarget, stmtProp);
            if (stmtProp !== "bind" || typeof inner !== "function")
              return inner;
            return (...args: unknown[]) =>
              inner.call(stmtTarget, ...args.map(coerce));
          },
        });
      };
    },
  });
}

/**
 * Once-per-isolate latch for the "no KV binding" warning — createAuth runs
 * per request, and a missing binding should log once, not per request.
 */
let missingKvWarned = false;

/** Test hook: reset the once-only latch between cases. */
export function resetMissingKvWarning(): void {
  missingKvWarned = false;
}

/**
 * The env subset createAuth needs, picked ONE way for every call site
 * (#214). Hand-written copies drifted: four routes dropped RESEND_* and
 * so silently ignored the operator's env sender/key on their emails.
 */
export function authEnvFrom(env: {
  BETTER_AUTH_SECRET: string;
  BETTER_AUTH_URL: string;
  RESEND_API_KEY?: string;
  RESEND_FROM?: string;
  CONTENT_CACHE?: KVNamespace;
}): Parameters<typeof createAuth>[1] {
  return {
    BETTER_AUTH_SECRET: env.BETTER_AUTH_SECRET,
    BETTER_AUTH_URL: env.BETTER_AUTH_URL,
    RESEND_API_KEY: env.RESEND_API_KEY,
    RESEND_FROM: env.RESEND_FROM,
    CONTENT_CACHE: env.CONTENT_CACHE,
  };
}

export function createAuth(
  d1: D1Database,
  env: {
    BETTER_AUTH_SECRET: string;
    BETTER_AUTH_URL: string;
    /** Optional Resend credentials — enable customer OTP sign-in mail. */
    RESEND_API_KEY?: string;
    RESEND_FROM?: string;
    /**
     * KV namespace for rate-limit counters (#182). Optional so a missing
     * binding (bare `vite dev`, tests, a misconfigured fork) degrades to
     * Better Auth's in-memory default instead of crashing — auth must
     * never 500 because rate-limit storage is absent.
     */
    CONTENT_CACHE?: KVNamespace;
  },
) {
  const db = drizzle(wrapD1ForDates(d1), { schema });

  if (!env.CONTENT_CACHE && !missingKvWarned) {
    missingKvWarned = true;
    console.warn(
      "[auth] CONTENT_CACHE KV binding absent — rate limiting falls back to per-isolate memory (fine for dev/tests, near-inert in production)",
    );
  }

  return betterAuth({
    database: drizzleAdapter(db, {
      provider: "sqlite",
      // Better Auth's adapter looks for singular model names ("user",
      // "session", "account", "verification"). Our Drizzle schema uses
      // plural names. Pass the schema explicitly and map the names.
      schema: {
        user: schema.users,
        session: schema.sessions,
        account: schema.accounts,
        verification: schema.verifications,
      },
    }),
    secret: env.BETTER_AUTH_SECRET,
    baseURL: env.BETTER_AUTH_URL,
    basePath: "/api/auth",
    emailAndPassword: {
      enabled: true,
      /**
       * Password reset by emailed link (feat/password-reset).
       *
       * Before this, a locked-out admin had NO recovery path: no route,
       * no UI, no sender — only a `/forget-password` entry in the
       * rate-limit guard's path list, guarding an endpoint that answered
       * nothing. Recovery meant someone with database access editing the
       * `accounts` row by hand.
       *
       * ## Token hygiene
       *
       * One hour, single-use. Better Auth stores the token in the
       * `verifications` table and DELETES the row when it is consumed, so
       * replaying a link that already set a password fails as
       * INVALID_TOKEN. An hour is the usual trade: long enough to survive
       * a slow mail hop, short enough that a link sitting in a shared or
       * later-compromised inbox stops being a key quickly.
       *
       * ## The 24h send throttle lives HERE, not in the route
       *
       * `sendResetPassword` is the single choke point every reset email
       * passes through — the /admin/forgot-password form action, a direct
       * POST to /api/auth/forget-password, and any future caller all land
       * on it. Putting the limit in the route would leave the raw endpoint
       * unthrottled, which is the same class of mistake the rate-limit
       * guard's comment records (a route-level guard that the profile
       * action bypassed entirely).
       *
       * Returning early WITHOUT sending is invisible to the caller:
       * Better Auth answers `{ status: true }` to /forget-password
       * regardless of what this callback does, and regardless of whether
       * the address matched an account. That is what keeps both the
       * "unknown email" and "already sent today" cases indistinguishable
       * from a successful send — see the forgot-password route for the
       * full enumeration argument.
       */
      sendResetPassword: async ({ user, url }) => {
        // Throttle keyed on the address, not the user id: the id is only
        // available for accounts that exist, and the key must be
        // computable for the not-found case too if this is ever reused.
        const key = await emailThrottleKey(user.email);
        const maySend = await claimResetSlot(d1, key);
        if (!maySend) return; // silent — see the enumeration note above

        await sendResetPasswordEmail(
          {
            RESEND_API_KEY: env.RESEND_API_KEY,
            RESEND_FROM: env.RESEND_FROM,
            DB: d1,
          },
          { email: user.email, url },
        );
      },
      /** One hour. Single-use is Better Auth's own behaviour. */
      resetPasswordTokenExpiresIn: 60 * 60,
      /**
       * Sign every other device out when a reset completes.
       *
       * Same reasoning the profile page's change-password action records:
       * a password reset is what you do when you believe someone else has
       * your credentials, so leaving their sessions alive would make the
       * reset cosmetic. More so here — the reset path is reached by people
       * who have LOST access, which is what a takeover looks like from the
       * victim's side.
       */
      revokeSessionsOnPasswordReset: true,
    },
    /**
     * Rate limiting — OFF by default in Better Auth, and nothing else in
     * this codebase limits auth attempts.
     *
     * That was survivable while the only credential surface was the login
     * form, but the self-service profile page adds a `currentPassword`
     * field behind an authenticated session. Without a limiter that field
     * is an online password-guessing oracle: an attacker with a stolen
     * session cookie (or a shared/unlocked machine) can brute-force the
     * account password at request speed and then use `revokeOtherSessions`
     * to lock the real owner out.
     *
     * Deliberately minimal: enable Better Auth's built-in limiter and take
     * its default rules (sign-in / sign-up / change-password /
     * change-email: 3 per 10s; OTP send / password reset: 3 per 60s;
     * everything else: 100 per 60s), keyed `${ip}|${path}` from
     * `x-forwarded-for` (Cloudflare sets it from the real client, and
     * IPv6 is grouped by /64 subnet so one phone can't dodge the limiter
     * by rotating within its allocation). Tightening specific paths is a
     * separate, evidence-driven change.
     *
     * ## Storage (#182)
     *
     * Counters live in KV (`CONTENT_CACHE`, `auth:rl:` prefix) via
     * `customStorage` — see ./kv-rate-limit.ts for why that hook and not
     * `secondaryStorage`. What this actually guarantees: the limiter is
     * APPROXIMATE across regions (KV is eventually consistent between
     * edge locations) but AUTHORITATIVE within one (every isolate reads
     * the same counter), and entries are TTL-bound (120s). Without KV the
     * default in-memory Map is per-isolate on Workers — near-inert
     * against a distributed attacker — so the binding-absent fallback
     * below is a dev/test convenience, not a production posture.
     */
    rateLimit: {
      enabled: true,
      ...(env.CONTENT_CACHE
        ? { customStorage: createKvRateLimitStorage(env.CONTENT_CACHE) }
        : {}),
    },
    session: {
      expiresIn: 60 * 60 * 24 * 7, // 7 days
      updateAge: 60 * 60 * 24, // refresh daily
    },
    user: {
      additionalFields: {
        role: { type: "string", defaultValue: "author", input: false },
      },
    },
    /**
     * Customer role assignment (v3.17 D1).
     *
     * The email-OTP sign-in auto-creates a user row for unknown emails.
     * Without this hook that row would inherit the `author` default —
     * an ADMIN role (authors can enter /admin and write articles). The
     * create-path hook keys off the endpoint that triggered the insert:
     * only `/sign-in/email-otp` (the customer flow) mints `customer`;
     * every admin path (invite signup, bootstrap signup, admin-created
     * users) keeps the `author` default and its explicit role writes.
     */
    databaseHooks: {
      user: {
        create: {
          before: async (user, ctx) => {
            if (ctx?.path === "/sign-in/email-otp") {
              return { data: { ...user, role: "customer" } };
            }
            return { data: user };
          },
        },
      },
    },
    plugins: [
      /**
       * Passwordless customer sign-in (v3.17 D1): a 6-digit code sent
       * over the same Resend path as order receipts. Codes are stored
       * hashed (a leaked verifications table must not be a login
       * table), expire in 5 minutes, allow 3 attempts. The send is
       * fire-and-forget from Better Auth's perspective; a missing
       * Resend config makes sign-in impossible but never 500s.
       */
      emailOTP({
        otpLength: 6,
        expiresIn: 300,
        allowedAttempts: 3,
        storeOTP: "hashed",
        async sendVerificationOTP({ email, otp, type }) {
          if (type !== "sign-in") return; // only the customer flow sends mail
          await sendSignInOtpEmail(
            {
              RESEND_API_KEY: env.RESEND_API_KEY,
              RESEND_FROM: env.RESEND_FROM,
              DB: d1,
            },
            { email, otp },
          );
        },
      }),
    ],
    advanced: {
      /**
       * Session cookie name — deliberately WITHOUT a `__Host-` prefix.
       *
       * ## Why not `__Host-` (issue #120)
       *
       * Better Auth composes the final name as an unconditional
       * concatenation (`cookies/index.mjs`):
       *
       *     name: `${secureCookiePrefix}${name}`
       *
       * where `secureCookiePrefix` is `"__Secure-"` in production. It does
       * not check whether the configured name already carries a prefix, so
       * `"__Host-khaopad_session"` shipped as
       * `__Secure-__Host-khaopad_session`.
       *
       * Per RFC 6265bis §4.1.3.2 a prefix only carries its guarantees when
       * it is the LEADING prefix. With `__Secure-` in front, `__Host-`
       * becomes an ordinary part of the name and browsers enforce nothing.
       * Verified on the deployed demo: a cookie named
       * `__Secure-__Host-probe` was accepted WITH a `Domain` attribute,
       * while a correctly-named `__Host-probe` with `Domain` was refused.
       *
       * So the old config bought no subdomain protection while looking
       * like it did — the worst of both.
       *
       * ## What we do instead
       *
       * Let Better Auth own the prefix. It emits `__Secure-khaopad_session`
       * in production, which browsers DO enforce (Secure-only transport).
       *
       * The attributes below then supply `__Host-`-equivalent hardening
       * ourselves: `path: "/"` and no `Domain` (crossSubDomainCookies stays
       * disabled, so Better Auth never sets one). The only thing not
       * browser-enforced is the "no subdomain may overwrite this name"
       * guarantee — which matters solely if this deployment ever gains
       * sibling subdomains on the registrable domain.
       *
       * Getting real `__Host-` enforcement needs an upstream Better Auth
       * change (skip the prefix when the name already has one), or writing
       * the Set-Cookie header by hand. Tracked in #120.
       */
      cookies: {
        session_token: {
          name: "khaopad_session",
          attributes: {
            // Explicit rather than relying on defaults: these ARE the
            // __Host- requirements, and a future default change should
            // not silently relax them.
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            // `secure` is derived by Better Auth from the environment, so
            // it stays true in production and false on http://localhost —
            // hardcoding it would break local dev sign-in.
          },
        },
      },
    },
  });
}

export type Auth = ReturnType<typeof createAuth>;
