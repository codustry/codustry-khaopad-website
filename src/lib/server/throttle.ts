import { dbErrorMessage } from "$lib/db-error";
/**
 * Durable fixed-window throttle for public endpoints that send mail or
 * write rows on behalf of an anonymous caller.
 *
 * Backed by the `auth_reset_throttle` table (migration 0033), which is
 * a generic `(key, last_sent_at, send_count)` counter: the same
 * strongly-consistent, single-statement claim the password-reset
 * throttle uses (see ./auth/reset-throttle.ts for why D1, not KV or the
 * ratelimit binding). Keys are namespaced (`newsletter-ip:…`) and are
 * keyed hashes, never a raw address or IP.
 *
 * Fails OPEN on a database error, like the reset throttle: a D1 hiccup
 * must not take a signup form down. The per-colo ratelimit binding,
 * where configured, still applies in front of it.
 */
import type { ThrottleD1 } from "$lib/server/auth/reset-throttle";

export interface ThrottleWindow {
  /** Claims allowed per window. */
  max: number;
  windowMs: number;
}

/**
 * Claim one slot for `key`. True when the caller may proceed; the claim
 * is recorded by the same statement that decides, so it is race-free.
 */
export async function claimThrottleSlot(
  db: ThrottleD1,
  key: string,
  window: ThrottleWindow,
  now: number = Date.now(),
): Promise<boolean> {
  const cutoff = now - window.windowMs;
  try {
    const result = await db
      .prepare(
        `INSERT INTO auth_reset_throttle (key, last_sent_at, send_count)
         VALUES (?1, ?2, 1)
         ON CONFLICT(key) DO UPDATE SET
           last_sent_at = CASE
             WHEN auth_reset_throttle.last_sent_at <= ?3 THEN ?2
             ELSE auth_reset_throttle.last_sent_at
           END,
           send_count = CASE
             WHEN auth_reset_throttle.last_sent_at <= ?3 THEN 1
             ELSE auth_reset_throttle.send_count + 1
           END
         WHERE auth_reset_throttle.last_sent_at <= ?3
            OR auth_reset_throttle.send_count < ?4`,
      )
      .bind(key, now, cutoff, window.max)
      .run();
    return (result.meta?.changes ?? 0) > 0;
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(
      "[throttle] claim failed — failing open:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
    return true;
  }
}
