import { describe, expect, it } from "vitest";
import {
  JITTER,
  MAX_ATTEMPTS,
  MAX_RETRY_AFTER_MS,
  RETRY_DELAYS_MS,
  backoffDelayMs,
  classifyResponse,
  nextState,
  parseRetryAfter,
} from "./policy";

const NOW = Date.parse("2026-01-01T00:00:00.000Z");

describe("classifyResponse", () => {
  it.each([200, 201, 202, 204, 299])("%i is a success", (status) => {
    expect(classifyResponse(status, null, NOW)).toEqual({ kind: "success" });
  });

  it.each([408, 425, 429, 500, 502, 503, 504, 599])(
    "%i is retryable",
    (status) => {
      expect(classifyResponse(status, null, NOW).kind).toBe("retryable");
    },
  );

  it.each([301, 302, 307, 400, 401, 403, 404, 405, 410, 413, 422])(
    "%i is not retryable",
    (status) => {
      expect(classifyResponse(status, null, NOW)).toEqual({
        kind: "permanent",
      });
    },
  );

  it("carries Retry-After on a retryable answer", () => {
    expect(classifyResponse(429, "120", NOW)).toEqual({
      kind: "retryable",
      retryAfterMs: 120_000,
    });
    expect(classifyResponse(503, null, NOW)).toEqual({
      kind: "retryable",
      retryAfterMs: null,
    });
  });
});

describe("parseRetryAfter", () => {
  it("reads delay-seconds", () => {
    expect(parseRetryAfter("0", NOW)).toBe(0);
    expect(parseRetryAfter(" 30 ", NOW)).toBe(30_000);
  });

  it("reads an HTTP date, never negative", () => {
    expect(parseRetryAfter(new Date(NOW + 90_000).toUTCString(), NOW)).toBe(
      90_000,
    );
    expect(parseRetryAfter(new Date(NOW - 90_000).toUTCString(), NOW)).toBe(0);
  });

  it("ignores missing or garbage values", () => {
    expect(parseRetryAfter(null, NOW)).toBeNull();
    expect(parseRetryAfter("", NOW)).toBeNull();
    expect(parseRetryAfter("soon", NOW)).toBeNull();
    expect(parseRetryAfter("-5", NOW)).toBeNull();
  });
});

describe("backoffDelayMs", () => {
  it("follows the schedule with jitter bounds", () => {
    RETRY_DELAYS_MS.forEach((base, i) => {
      const attempt = i + 1;
      expect(backoffDelayMs(attempt, () => 0)).toBe(
        Math.round(base * (1 - JITTER)),
      );
      expect(backoffDelayMs(attempt, () => 0.5)).toBe(base);
      expect(backoffDelayMs(attempt, () => 0.999999)).toBeLessThanOrEqual(
        Math.round(base * (1 + JITTER)),
      );
    });
  });

  it("jitter spreads random draws within ±20%", () => {
    for (let i = 0; i < 200; i++) {
      const d = backoffDelayMs(1);
      expect(d).toBeGreaterThanOrEqual(48_000);
      expect(d).toBeLessThanOrEqual(72_000);
    }
  });

  it("clamps attempts past the end of the schedule", () => {
    const last = RETRY_DELAYS_MS[RETRY_DELAYS_MS.length - 1];
    expect(backoffDelayMs(99, () => 0.5)).toBe(last);
  });
});

describe("nextState", () => {
  const mid = () => 0.5;

  it("success and permanent failures are terminal", () => {
    expect(nextState(1, { kind: "success" }, NOW)).toEqual({
      status: "succeeded",
      nextAttemptAt: null,
    });
    expect(nextState(1, { kind: "permanent" }, NOW)).toEqual({
      status: "failed",
      nextAttemptAt: null,
    });
  });

  it("walks the retry schedule, then goes dead", () => {
    for (let attempt = 1; attempt < MAX_ATTEMPTS; attempt++) {
      const s = nextState(attempt, { kind: "retryable" }, NOW, mid);
      expect(s.status).toBe("pending");
      expect(Date.parse(s.nextAttemptAt!) - NOW).toBe(
        RETRY_DELAYS_MS[attempt - 1],
      );
    }
    expect(nextState(MAX_ATTEMPTS, { kind: "retryable" }, NOW, mid)).toEqual({
      status: "dead",
      nextAttemptAt: null,
    });
  });

  it("waits at least as long as Retry-After asks, capped at 24 h", () => {
    const longer = nextState(
      1,
      { kind: "retryable", retryAfterMs: 10 * 60_000 },
      NOW,
      mid,
    );
    expect(Date.parse(longer.nextAttemptAt!) - NOW).toBe(10 * 60_000);

    const shorter = nextState(
      1,
      { kind: "retryable", retryAfterMs: 5_000 },
      NOW,
      mid,
    );
    expect(Date.parse(shorter.nextAttemptAt!) - NOW).toBe(RETRY_DELAYS_MS[0]);

    const huge = nextState(
      1,
      { kind: "retryable", retryAfterMs: 10 * MAX_RETRY_AFTER_MS },
      NOW,
      mid,
    );
    expect(Date.parse(huge.nextAttemptAt!) - NOW).toBe(MAX_RETRY_AFTER_MS);
  });

  it("Retry-After does not extend the attempt budget", () => {
    expect(
      nextState(
        MAX_ATTEMPTS,
        { kind: "retryable", retryAfterMs: 60_000 },
        NOW,
        mid,
      ).status,
    ).toBe("dead");
  });
});
