import { dbErrorMessage } from "$lib/db-error";
/**
 * Run work after the response without letting the Worker drop it.
 *
 * On Cloudflare Workers, a promise that is still pending when the
 * Response is returned may be cancelled once the isolate is done with
 * the request. A bare `void dispatchEvent(...)` can therefore be cut off
 * mid-attempt (the delivery then waits for the retry sweep), and
 * `void track(...)` loses analytics inserts.
 *
 * `background(platform, promise)` hands the promise to
 * `platform.context.waitUntil` when the adapter supplies one, so the
 * work outlives the response. Without a context (vite dev, tests) the
 * promise simply runs on, as before. Rejections are swallowed and
 * logged: background work must never surface as an unhandled rejection
 * or fail the request that started it.
 */
export type BackgroundPlatform =
  | {
      context?: { waitUntil(promise: Promise<unknown>): void };
    }
  | null
  | undefined;

export function background(
  platform: BackgroundPlatform,
  work: Promise<unknown>,
): void {
  const guarded = work.catch((err: unknown) => {
    // eslint-disable-next-line no-console
    console.warn(
      "[background] task failed:",
      err instanceof Error ? dbErrorMessage(err) : err,
    );
  });
  const waitUntil = platform?.context?.waitUntil;
  if (typeof waitUntil === "function") {
    // Called as a method: the Workers ExecutionContext checks `this`.
    platform!.context!.waitUntil(guarded);
  }
}

/**
 * The `waitUntil` callback form, for code that receives a function
 * rather than the platform (e.g. a service constructed with an
 * `emitEvent` hook). Returns undefined when there is no context.
 */
export function waitUntilOf(
  platform: BackgroundPlatform,
): ((promise: Promise<unknown>) => void) | undefined {
  const ctx = platform?.context;
  if (!ctx || typeof ctx.waitUntil !== "function") return undefined;
  return (p) => ctx.waitUntil(p);
}
