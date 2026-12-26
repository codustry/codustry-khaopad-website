/**
 * Retry policy for webhook deliveries (#113). Pure functions, no I/O:
 * the dispatcher feeds them an attempt's result and stores what they
 * return.
 *
 * Schedule: the first attempt runs when the event fires. After a
 * retryable failure the next attempt is due 1 min, 5 min, 30 min, 2 h and
 * 12 h later (each ±20% jitter, so a receiver that comes back is not hit
 * by every queued delivery in the same second). After the sixth attempt
 * fails the delivery is `dead`: kept, visible in /admin/webhooks, and
 * only retried by hand.
 *
 * Retryable: no response at all (DNS, TLS, connection reset, timeout),
 * 408, 425, 429 and 5xx. A `Retry-After` header on those pushes the next
 * attempt out to at least that time (capped at 24 h).
 * Not retryable (status `failed`): any other 4xx, a 3xx (redirects are
 * never followed, so the URL is wrong) and a URL that no longer passes
 * validation. Retrying those would send the same request to the same
 * answer.
 */
import type { WebhookDeliveryStatus } from "$lib/server/content/types";

/** Delay before attempt n+1, indexed by n-1 (n = attempts made). */
export const RETRY_DELAYS_MS = [
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 60 * 60_000,
  12 * 60 * 60_000,
] as const;

/** Total attempts, the first one included. */
export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

/** Jitter: the delay is scaled by a factor in [1 - J, 1 + J). */
export const JITTER = 0.2;

/** Longest wait a `Retry-After` header can ask for. */
export const MAX_RETRY_AFTER_MS = 24 * 60 * 60_000;

export type AttemptOutcome =
  | { kind: "success" }
  | { kind: "retryable"; retryAfterMs?: number | null }
  | { kind: "permanent" };

const RETRYABLE_4XX = new Set([408, 425, 429]);

/**
 * Parse a `Retry-After` value: delay-seconds or an HTTP date. Returns
 * milliseconds from `nowMs` (never negative), or null when absent or
 * unparseable.
 */
export function parseRetryAfter(
  value: string | null | undefined,
  nowMs: number,
): number | null {
  if (value == null) return null;
  const v = value.trim();
  if (v === "") return null;
  if (/^\d+$/.test(v)) return Number(v) * 1000;
  // An HTTP date always names a weekday and month; without letters this
  // is junk like "-5", which Date.parse would read as a year.
  if (!/[a-z]/i.test(v)) return null;
  const at = Date.parse(v);
  if (Number.isNaN(at)) return null;
  return Math.max(0, at - nowMs);
}

/** Classify an HTTP answer. */
export function classifyResponse(
  status: number,
  retryAfter: string | null,
  nowMs: number,
): AttemptOutcome {
  if (status >= 200 && status < 300) return { kind: "success" };
  if (status >= 500 || RETRYABLE_4XX.has(status)) {
    return {
      kind: "retryable",
      retryAfterMs: parseRetryAfter(retryAfter, nowMs),
    };
  }
  return { kind: "permanent" };
}

/**
 * Delay before the next attempt, after `attempt` attempts have failed.
 * `random` is injectable for tests.
 */
export function backoffDelayMs(
  attempt: number,
  random: () => number = Math.random,
): number {
  const i = Math.min(Math.max(attempt, 1), RETRY_DELAYS_MS.length) - 1;
  const base = RETRY_DELAYS_MS[i];
  return Math.round(base * (1 - JITTER + 2 * JITTER * random()));
}

/**
 * The state after an attempt: `attempt` is the number of attempts made,
 * this one included.
 */
export function nextState(
  attempt: number,
  outcome: AttemptOutcome,
  nowMs: number,
  random: () => number = Math.random,
): { status: WebhookDeliveryStatus; nextAttemptAt: string | null } {
  if (outcome.kind === "success") {
    return { status: "succeeded", nextAttemptAt: null };
  }
  if (outcome.kind === "permanent") {
    return { status: "failed", nextAttemptAt: null };
  }
  if (attempt >= MAX_ATTEMPTS) return { status: "dead", nextAttemptAt: null };
  let delay = backoffDelayMs(attempt, random);
  if (outcome.retryAfterMs != null) {
    delay = Math.max(delay, Math.min(outcome.retryAfterMs, MAX_RETRY_AFTER_MS));
  }
  return {
    status: "pending",
    nextAttemptAt: new Date(nowMs + delay).toISOString(),
  };
}
