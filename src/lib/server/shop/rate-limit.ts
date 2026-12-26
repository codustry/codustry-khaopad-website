import { dbErrorMessage } from "$lib/db-error";
/**
 * Durable rate limiting for the guest-facing shop endpoints.
 *
 * ## What it guards
 *
 * Every shop endpoint a stranger can call without an account:
 *
 *   - order lookup and email-proof order access — order numbers are
 *     sequential, so (number, email) pairs could otherwise be walked;
 *   - discount codes — a distinct answer per code would confirm valid
 *     ones to a brute-forcer;
 *   - checkout start / pay — each call holds stock for 15–60 minutes, so
 *     a loop could keep the shelf "sold out" for real customers;
 *   - back-in-stock signup — each call can mail a third party.
 *
 * ## Why D1 (and not KV or memory)
 *
 * The same reasoning as `$lib/server/auth/reset-throttle.ts`: per-isolate
 * memory resets and is never shared, and production KV caches reads for
 * at least 60 seconds and is eventually consistent between colos — a KV
 * counter in a 10-minute window barely counts. D1 is strongly consistent.
 * The decision is ONE statement (`INSERT ... ON CONFLICT DO UPDATE ...
 * WHERE`), so concurrent requests cannot both read "under the limit".
 *
 * ## Privacy
 *
 * Keys are keyed hashes of `<bucket>:<identifier>` — the table never
 * holds a raw IP address or email. The hash is `hashIp` from
 * `$lib/server/forms` (HMAC-SHA256 under an HKDF key derived from
 * BETTER_AUTH_SECRET), the same scheme as the other public-endpoint
 * limiters: a plain SHA-256 of an IPv4 address can be reversed by trying
 * all 2^32 addresses, so a leaked table of unkeyed digests would be a
 * table of IPs. Without a secret it falls back to plain SHA-256, as
 * `hashIp` does, so a misconfigured install still limits.
 *
 * ## Failure mode
 *
 * Fail OPEN: a database error must never block a customer from paying.
 * Deployments can switch the limiter off with SHOP_RATE_LIMITS=off.
 */
import { hashIp } from "$lib/server/forms";

/** One limiter rule: at most `limit` hits per `windowMs`. */
export type RateLimitRule = { bucket: string; limit: number; windowMs: number };

const MINUTE = 60 * 1000;

/**
 * The shop's rules. Generous enough that a real customer — or a shared
 * office/CGNAT address — never notices; tight enough that walking order
 * numbers or code space is impractically slow.
 */
export const SHOP_RATE_LIMITS = {
  /** Failed email proofs (lookup form, ?email=, x-order-email) per IP. */
  orderEmailFailures: {
    bucket: "order-email-fail",
    limit: 10,
    windowMs: 10 * MINUTE,
  },
  /** Rejected discount codes per IP. */
  discountFailures: {
    bucket: "discount-fail",
    limit: 10,
    windowMs: 10 * MINUTE,
  },
  /** checkout/start calls per IP (each one reserves stock). */
  checkoutStart: { bucket: "checkout-start", limit: 20, windowMs: 10 * MINUTE },
  /** checkout/pay calls per IP (each one can extend holds to 60 min). */
  checkoutPay: { bucket: "checkout-pay", limit: 30, windowMs: 10 * MINUTE },
  /** Back-in-stock signups per IP. */
  backInStockIp: { bucket: "bis-ip", limit: 10, windowMs: 60 * MINUTE },
  /** Back-in-stock signups (= confirmation mails) per email address. */
  backInStockEmail: { bucket: "bis-email", limit: 3, windowMs: 60 * MINUTE },
  /** Transfer-slip uploads per IP (each one may cost a provider check). */
  slipUploadIp: { bucket: "slip-upload-ip", limit: 10, windowMs: 60 * MINUTE },
  /** Transfer-slip uploads per order. */
  slipUploadOrder: {
    bucket: "slip-upload-order",
    limit: 6,
    windowMs: 60 * MINUTE,
  },
} as const satisfies Record<string, RateLimitRule>;

/** Minimal D1 surface — tests supply a shim. */
export interface RateLimitD1 {
  prepare(sql: string): {
    bind(...args: unknown[]): {
      run(): Promise<{ meta?: unknown }>;
      first<T = Record<string, unknown>>(): Promise<T | null>;
    };
  };
}

/**
 * Where counters live and what keys their hashes: the D1 binding plus
 * `env.BETTER_AUTH_SECRET`. Build it with {@link rateLimitStore}.
 */
export type RateLimitStore = { db: RateLimitD1; secret?: string };

/** The limiter store for this request's env. */
export function rateLimitStore(env: {
  DB: unknown;
  BETTER_AUTH_SECRET?: string;
}): RateLimitStore {
  return { db: env.DB as RateLimitD1, secret: env.BETTER_AUTH_SECRET };
}

/** Env knob: SHOP_RATE_LIMITS=off disables every shop limiter. */
export function shopRateLimitsEnabled(env: {
  SHOP_RATE_LIMITS?: string;
}): boolean {
  return (env.SHOP_RATE_LIMITS ?? "").trim().toLowerCase() !== "off";
}

/** Client IP for keying — Cloudflare's header first, like the auth guard. */
export function clientIp(request: Request): string {
  return (
    request.headers.get("cf-connecting-ip") ??
    request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ??
    "unknown"
  );
}

/**
 * Stable, non-reversible key. Identifiers are trimmed and lowercased.
 * `secret` keys the hash (see Privacy above); pass the store's secret.
 */
export async function rateLimitKey(
  bucket: string,
  identifier: string,
  secret?: string,
): Promise<string> {
  return `${bucket}:${await hashIp(`${bucket}:${identifier.trim().toLowerCase()}`, secret)}`;
}

function changes(meta: unknown): number {
  return (meta as { changes?: number } | undefined)?.changes ?? 0;
}

/**
 * Count one hit and say whether it is allowed. The window resets once
 * `windowMs` has passed since it opened. Returns false when the caller is
 * over the limit (the hit is not recorded then). Fails open.
 */
export async function hitRateLimit(
  { db, secret }: RateLimitStore,
  rule: RateLimitRule,
  identifier: string,
  now: number = Date.now(),
): Promise<boolean> {
  try {
    const key = await rateLimitKey(rule.bucket, identifier, secret);
    const cutoff = now - rule.windowMs;
    const result = await db
      .prepare(
        `INSERT INTO shop_rate_limits (key, window_start, count)
         VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET
           window_start = CASE WHEN shop_rate_limits.window_start <= ?3
                               THEN ?2 ELSE shop_rate_limits.window_start END,
           count = CASE WHEN shop_rate_limits.window_start <= ?3
                        THEN 1 ELSE shop_rate_limits.count + 1 END
         WHERE shop_rate_limits.window_start <= ?3
            OR shop_rate_limits.count < ?4`,
      )
      .bind(key, now, cutoff, rule.limit)
      .run();
    return changes(result.meta) > 0;
  } catch (err) {
    console.warn(
      `[shop.rate-limit] ${rule.bucket} check failed — failing open:`,
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    return true;
  }
}

/**
 * Is `identifier` currently over the limit? Read-only — for rules that
 * count FAILURES (hitRateLimit is called on a failure), so a caller can
 * refuse even a correct guess once too many wrong ones came in. Fails
 * open.
 */
export async function isRateLimited(
  { db, secret }: RateLimitStore,
  rule: RateLimitRule,
  identifier: string,
  now: number = Date.now(),
): Promise<boolean> {
  try {
    const key = await rateLimitKey(rule.bucket, identifier, secret);
    const row = await db
      .prepare(
        `SELECT count FROM shop_rate_limits
         WHERE key = ?1 AND window_start > ?2`,
      )
      .bind(key, now - rule.windowMs)
      .first<{ count: number }>();
    return (row?.count ?? 0) >= rule.limit;
  } catch {
    return false;
  }
}

/** Drop counters whose window closed long ago (cron sweep). */
export async function pruneRateLimits(
  db: RateLimitD1,
  now: number = Date.now(),
  olderThanMs = 24 * 60 * MINUTE,
): Promise<number> {
  const result = await db
    .prepare(`DELETE FROM shop_rate_limits WHERE window_start < ?1`)
    .bind(now - olderThanMs)
    .run();
  return changes(result.meta);
}

/** What callers pass into canViewOrder to throttle email proofs. */
export type OrderEmailThrottle = { store: RateLimitStore; ip: string };

/** The email-proof throttle for this request, or undefined when disabled. */
export function orderEmailThrottle(
  env: { DB: unknown; BETTER_AUTH_SECRET?: string; SHOP_RATE_LIMITS?: string },
  request: Request,
): OrderEmailThrottle | undefined {
  if (!shopRateLimitsEnabled(env)) return undefined;
  return { store: rateLimitStore(env), ip: clientIp(request) };
}

/**
 * What callers pass into applyPendingDiscount so a code arriving in the
 * discount cookie counts toward the same per-IP failure budget as the
 * POST /api/shop/cart/discount form.
 */
export type DiscountThrottle = { store: RateLimitStore; ip: string };

/** The discount-failure throttle for this request, or undefined when disabled. */
export function discountThrottle(
  env: { DB: unknown; BETTER_AUTH_SECRET?: string; SHOP_RATE_LIMITS?: string },
  request: Request,
): DiscountThrottle | undefined {
  if (!shopRateLimitsEnabled(env)) return undefined;
  return { store: rateLimitStore(env), ip: clientIp(request) };
}

/** JSON body for a 429 from a shop endpoint. */
export const RATE_LIMITED_BODY = {
  ok: false,
  code: "RATE_LIMITED",
  message: "Too many attempts — please wait a few minutes and try again.",
} as const;
