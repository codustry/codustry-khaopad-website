import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDelayedFlag, trickle } from "./delayed-flag";

describe("createDelayedFlag", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("stays quiet for operations faster than the delay", () => {
    const seen: boolean[] = [];
    const flag = createDelayedFlag(150, (on) => seen.push(on));
    flag.set(true);
    vi.advanceTimersByTime(149);
    flag.set(false);
    vi.advanceTimersByTime(500);
    expect(seen).toEqual([]);
  });

  it("turns on after the delay and off immediately", () => {
    const seen: boolean[] = [];
    const flag = createDelayedFlag(300, (on) => seen.push(on));
    flag.set(true);
    vi.advanceTimersByTime(300);
    expect(seen).toEqual([true]);
    flag.set(false);
    expect(seen).toEqual([true, false]);
  });

  it("does not restart the timer on repeated on requests", () => {
    const seen: boolean[] = [];
    const flag = createDelayedFlag(150, (on) => seen.push(on));
    flag.set(true);
    vi.advanceTimersByTime(100);
    flag.set(true);
    vi.advanceTimersByTime(50);
    expect(seen).toEqual([true]);
  });

  it("dispose cancels a pending timer", () => {
    const seen: boolean[] = [];
    const flag = createDelayedFlag(150, (on) => seen.push(on));
    flag.set(true);
    flag.dispose();
    vi.advanceTimersByTime(1000);
    expect(seen).toEqual([]);
  });
});

describe("trickle", () => {
  it("rises quickly at first, slowly later, and never passes the ceiling", () => {
    let p = 0.08;
    const steps: number[] = [];
    for (let i = 0; i < 200; i++) steps.push((p = trickle(p)));
    expect(steps[0] - 0.08).toBeGreaterThan(steps[150] - steps[149]);
    expect(Math.max(...steps)).toBeLessThanOrEqual(0.9);
    expect(trickle(0.95)).toBe(0.95);
  });
});
