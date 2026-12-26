/**
 * `confirmAction()` — a styled, translatable replacement for
 * `window.confirm()`.
 *
 * `window.confirm()` is unstyled, blocks the tab, and its buttons are in
 * the browser's language rather than the admin's. 23 call sites used it
 * (AUDIT X9). This returns a promise instead, resolved by the
 * `ConfirmHost` the admin layout mounts once:
 *
 *   if (!(await confirmAction({ title: m.admin_delete_named_confirm({ name }), tone: "critical" }))) return;
 *
 * For a `<form use:enhance>`, `confirmSubmit()` wraps the same dialog as
 * a SubmitFunction:
 *
 *   <form method="POST" action="?/delete" use:enhance={confirmSubmit({ title, tone: "critical" })}>
 *
 * Without a mounted host (a page rendered outside the admin layout, or a
 * unit test) it falls back to `window.confirm`, so a caller never hangs.
 */

import type { SubmitFunction } from "@sveltejs/kit";

export type ConfirmOptions = {
  title: string;
  body?: string;
  confirmLabel?: string;
  cancelLabel?: string;
  /** `critical` = destructive: red confirm button, Cancel focused first. */
  tone?: "default" | "critical";
};

type Pending = ConfirmOptions & { resolve: (ok: boolean) => void };

class ConfirmState {
  current = $state<Pending | null>(null);
  hosts = 0;

  settle(ok: boolean): void {
    const pending = this.current;
    this.current = null;
    pending?.resolve(ok);
  }
}

export const confirmState = new ConfirmState();

export function confirmAction(options: ConfirmOptions): Promise<boolean> {
  if (confirmState.hosts === 0) {
    if (typeof window === "undefined") return Promise.resolve(false);
    const text = options.body
      ? `${options.title}\n\n${options.body}`
      : options.title;
    return Promise.resolve(window.confirm(text));
  }
  // A second request while one is open cancels the first rather than
  // stacking dialogs.
  confirmState.settle(false);
  return new Promise<boolean>((resolve) => {
    confirmState.current = { ...options, resolve };
  });
}

/**
 * A `use:enhance` submit function that asks first and cancels the submit
 * when the dialog is dismissed. The default enhance callback (update the
 * page, apply the result) runs after a confirmed submit.
 */
export function confirmSubmit(options: ConfirmOptions): SubmitFunction {
  return async ({ cancel }) => {
    if (!(await confirmAction(options))) cancel();
  };
}
