/**
 * A boolean that turns on only after it has been requested for `delay`
 * ms, and turns off immediately.
 *
 * Loading feedback that appears for a 90 ms navigation is worse than
 * none: it flashes, shifts attention, and makes a fast app feel slow.
 * Shopify's admin shows its loading bar and spinners only for operations
 * that take longer than a short threshold; this is that threshold.
 * Used by the navigation progress bar (150 ms) and IndexTable's reload
 * state (300 ms).
 */
export type DelayedFlag = {
  /** Request on or off. On starts the timer; off cancels it and reports false. */
  set(on: boolean): void;
  /** Cancel any pending timer (component teardown). */
  dispose(): void;
};

export function createDelayedFlag(
  delay: number,
  onChange: (on: boolean) => void,
  timers: {
    setTimeout: (fn: () => void, ms: number) => unknown;
    clearTimeout: (handle: unknown) => void;
  } = {
    setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
    clearTimeout: (h) =>
      globalThis.clearTimeout(h as ReturnType<typeof setTimeout>),
  },
): DelayedFlag {
  let handle: unknown = null;
  let current = false;
  const emit = (on: boolean) => {
    if (on === current) return;
    current = on;
    onChange(on);
  };
  return {
    set(on) {
      if (on) {
        if (current || handle !== null) return;
        handle = timers.setTimeout(() => {
          handle = null;
          emit(true);
        }, delay);
      } else {
        if (handle !== null) timers.clearTimeout(handle);
        handle = null;
        emit(false);
      }
    },
    dispose() {
      if (handle !== null) timers.clearTimeout(handle);
      handle = null;
    },
  };
}

/**
 * Progress-bar trickle: approaches (never reaches) `ceiling`, fast at
 * first and slower as it goes, so a long navigation still looks alive
 * and a short one jumps to done.
 */
export function trickle(progress: number, ceiling = 0.9): number {
  if (progress >= ceiling) return progress;
  const step =
    progress < 0.2
      ? 0.1
      : progress < 0.5
        ? 0.04
        : progress < 0.8
          ? 0.02
          : 0.005;
  return Math.min(ceiling, progress + step);
}
