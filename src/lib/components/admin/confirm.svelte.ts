/**
 * `confirmAction()` — a styled, translatable replacement for
 * `window.confirm()`.
 *
 * `window.confirm()` is unstyled, blocks the tab, and its buttons are in
 * the browser's language rather than the admin's. 23 call sites used it
 * (AUDIT X9). This returns a promise instead, resolved by the
 * `ConfirmHost` the admin layout mounts once:
 *
 *   if (!(await confirmAction({ title: m.cms_delete_confirm(), tone: "critical" }))) return;
 *
 * Without a mounted host (a page rendered outside the admin layout, or a
 * unit test) it falls back to `window.confirm`, so a caller never hangs.
 */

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
