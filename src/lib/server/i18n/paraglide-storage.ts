import { AsyncLocalStorage } from "node:async_hooks";

/**
 * Minimal slice of the generated Paraglide runtime that we touch. Kept
 * structural so the helper can be unit-tested without compiling messages.
 */
export interface ParaglideStorageRuntime {
  serverAsyncLocalStorage?: unknown;
  overwriteServerAsyncLocalStorage(storage: never): void;
}

/**
 * Install a real per-request AsyncLocalStorage for Paraglide's server-side
 * `getLocale()`.
 *
 * Workers serve many requests concurrently in one isolate, and our hooks
 * await D1/KV inside `run()`. A hand-rolled "store" held in one module
 * variable is therefore shared by every in-flight request: an English
 * request overwrote (and, in its `finally`, cleared) the locale of a Thai
 * request rendering at the same time. `node:async_hooks` is available
 * under the `nodejs_compat` flag, which wrangler.toml already enables.
 *
 * Idempotent: if a store is already installed (for example by
 * `paraglideMiddleware`), it is left alone.
 */
export function installParaglideAsyncStorage(
  runtime: ParaglideStorageRuntime,
): void {
  if (runtime.serverAsyncLocalStorage) return;
  runtime.overwriteServerAsyncLocalStorage(new AsyncLocalStorage() as never);
}
