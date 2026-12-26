/**
 * Toasts: short, non-blocking feedback after an action (AUDIT X10: the
 * admin had no feedback system, so success was ad-hoc inline text or
 * nothing at all).
 *
 *   toast.success(m.admin_toast_saved());
 *   toast.success(m.x_archived(), { action: { label: m.admin_undo(), onClick: undo } });
 *   toast.error(message);
 *
 * Rules (Polaris toast): 5 s by default, 10 s when there is an action to
 * reach; errors are announced assertively (`role="alert"`), the rest
 * politely. A toast pauses while hovered or focused (WCAG 2.2.1), and
 * at most three show at once.
 *
 * `enhanceWithToast()` wires a `use:enhance` form to it, so pages stop
 * hand-rolling a `$state` message per form.
 */
import type { ActionResult, SubmitFunction } from "@sveltejs/kit";
import { deserialize } from "$app/forms";
import { invalidateAll } from "$app/navigation";
import * as m from "$lib/paraglide/messages";

export type ToastTone = "success" | "error" | "info";

export type ToastAction = { label: string; onClick: () => void };

export type ToastItem = {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
  duration: number;
};

export type ToastOptions = { action?: ToastAction; duration?: number };

const MAX_VISIBLE = 3;
export const TOAST_DURATION_MS = 5000;
export const TOAST_DURATION_WITH_ACTION_MS = 10000;

type Timer = {
  handle: ReturnType<typeof setTimeout> | null;
  startedAt: number;
  remaining: number;
};

class Toaster {
  items = $state<ToastItem[]>([]);
  #next = 1;
  #timers = new Map<number, Timer>();

  push(message: string, tone: ToastTone, options: ToastOptions = {}): number {
    const id = this.#next++;
    const duration =
      options.duration ??
      (options.action ? TOAST_DURATION_WITH_ACTION_MS : TOAST_DURATION_MS);
    this.items = [
      ...this.items,
      { id, message, tone, action: options.action, duration },
    ].slice(-MAX_VISIBLE);
    this.#timers.set(id, { handle: null, startedAt: 0, remaining: duration });
    this.resume(id);
    return id;
  }

  dismiss(id: number): void {
    const timer = this.#timers.get(id);
    if (timer?.handle) clearTimeout(timer.handle);
    this.#timers.delete(id);
    this.items = this.items.filter((t) => t.id !== id);
  }

  pause(id: number): void {
    const timer = this.#timers.get(id);
    if (!timer?.handle) return;
    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remaining -= Date.now() - timer.startedAt;
  }

  resume(id: number): void {
    const timer = this.#timers.get(id);
    if (!timer || timer.handle || typeof window === "undefined") return;
    timer.startedAt = Date.now();
    timer.handle = setTimeout(
      () => this.dismiss(id),
      Math.max(timer.remaining, 1000),
    );
  }
}

export const toaster = new Toaster();

export const toast = {
  success: (message: string, options?: ToastOptions) =>
    toaster.push(message, "success", options),
  /**
   * Success toast with an Undo button (10 s). `onUndo` runs when the
   * button is pressed; if it throws or rejects, an error toast follows.
   * Shopify offers Undo for reversible bulk/status changes rather than a
   * confirm dialog up front.
   */
  undoable: (message: string, onUndo: () => unknown | Promise<unknown>) =>
    toaster.push(message, "success", {
      action: {
        label: m.admin_undo(),
        onClick: () => {
          void Promise.resolve()
            .then(onUndo)
            .then(
              () => toast.info(m.admin_toast_undone()),
              () => toast.error(m.admin_toast_error()),
            );
        },
      },
    }),
  error: (message: string, options?: ToastOptions) =>
    toaster.push(message, "error", options),
  info: (message: string, options?: ToastOptions) =>
    toaster.push(message, "info", options),
};

/**
 * A `use:enhance` submit function that shows a toast for the result:
 * `success` on a successful action, the action's own `error` string (or
 * `error`, or a generic message) on a failure. The page still updates as
 * it would with a bare `use:enhance`.
 */
export function enhanceWithToast(
  messages: { success?: string; error?: string } = {},
): SubmitFunction {
  return () =>
    async ({ result, update }) => {
      await update();
      if (result.type === "success") {
        if (messages.success) toast.success(messages.success);
      } else if (result.type === "failure") {
        const data = result.data as { error?: unknown } | undefined;
        const text =
          typeof data?.error === "string" ? data.error : messages.error;
        toast.error(text ?? m.admin_toast_error());
      } else if (result.type === "error") {
        toast.error(messages.error ?? m.admin_toast_error());
      }
    };
}

/**
 * Post to a SvelteKit form action from script (an Undo button has no
 * form to submit), then refresh the page data like `use:enhance` would.
 * Rejects when the action fails, so `toast.undoable` can report it.
 *
 *   toast.undoable(m.x_archived(), () =>
 *     submitAction("?/bulk", { ids: [id], op: "activate" }));
 */
export async function submitAction(
  action: string,
  fields: Record<string, string | string[]>,
  fetcher: typeof fetch = fetch,
): Promise<ActionResult> {
  const body = new FormData();
  for (const [key, value] of Object.entries(fields)) {
    for (const v of Array.isArray(value) ? value : [value]) body.append(key, v);
  }
  const response = await fetcher(action, {
    method: "POST",
    body,
    headers: { "x-sveltekit-action": "true" },
  });
  const result = deserialize(await response.text());
  if (result.type === "failure" || result.type === "error") {
    throw new Error(`Action ${action} failed`);
  }
  await invalidateAll();
  return result;
}
