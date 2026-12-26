/**
 * `use:focusTrap` — modal focus management for hand-rolled dialogs.
 *
 * On mount: remembers the element that had focus and moves focus into the
 * node (the `[data-autofocus]` element if any, else the first focusable,
 * else the node itself). While mounted: Tab / Shift+Tab wrap inside the
 * node; Escape calls `onEscape`. On destroy: focus returns to the element
 * that opened it (if it is still in the document).
 *
 * Mount it on an element that only exists while the dialog is open
 * (inside the `{#if open}` block) so mount/destroy track open/close.
 */

const FOCUSABLE = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=hidden])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "[contenteditable]",
  '[tabindex]:not([tabindex="-1"])',
].join(",");

export function focusableIn(root: HTMLElement): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE)).filter(
    (el) => !el.hasAttribute("inert") && el.getClientRects().length > 0,
  );
}

export interface FocusTrapOptions {
  onEscape?: () => void;
}

export function focusTrap(node: HTMLElement, options: FocusTrapOptions = {}) {
  let opts = options;
  const previous =
    typeof document !== "undefined"
      ? (document.activeElement as HTMLElement | null)
      : null;

  const initial = () => {
    const target =
      node.querySelector<HTMLElement>("[data-autofocus]") ??
      focusableIn(node)[0] ??
      node;
    if (target === node && !node.hasAttribute("tabindex")) {
      node.setAttribute("tabindex", "-1");
    }
    target.focus();
  };
  // After the current tick so content rendered in the same flush exists.
  queueMicrotask(initial);

  function onKeydown(event: KeyboardEvent) {
    if (event.key === "Escape" && opts.onEscape) {
      event.preventDefault();
      event.stopPropagation();
      opts.onEscape();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusableIn(node);
    if (items.length === 0) {
      event.preventDefault();
      node.focus();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement as HTMLElement | null;
    if (event.shiftKey && (active === first || !node.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !node.contains(active))) {
      event.preventDefault();
      first.focus();
    }
  }

  // Focus escaping by other means (a click on the backdrop, a script)
  // is pulled back in.
  function onFocusIn(event: FocusEvent) {
    if (!node.contains(event.target as Node)) initial();
  }

  document.addEventListener("keydown", onKeydown, true);
  document.addEventListener("focusin", onFocusIn);

  return {
    update(next: FocusTrapOptions) {
      opts = next;
    },
    destroy() {
      document.removeEventListener("keydown", onKeydown, true);
      document.removeEventListener("focusin", onFocusIn);
      // Deferred: the opener may still be `inert` until the same flush
      // that removed this node finishes.
      if (previous && previous.isConnected) {
        queueMicrotask(() => previous.focus());
      }
    },
  };
}
