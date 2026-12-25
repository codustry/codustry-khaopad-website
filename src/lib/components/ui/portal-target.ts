/**
 * Where overlay primitives portal their content.
 *
 * bits-ui portals to `body` by default. The admin design tokens (colours,
 * radius, shadows, dark mode, the Thai type rules) are scoped to
 * `[data-surface="admin"]`, so an overlay portalled to `body` would render
 * with the storefront's palette. Portalling into the admin surface keeps
 * the tokens and still escapes every scroll container and stacking
 * context below it.
 *
 * Outside the admin (or during SSR, where nothing is portalled) this
 * falls back to `body`.
 */
export const ADMIN_SURFACE_SELECTOR = '[data-surface="admin"]';

/** Minimal slice of `Document` this needs, so tests can pass a fake. */
export type QueryableDocument = Pick<Document, "querySelector">;

export function overlayPortalTarget(
  doc: QueryableDocument | undefined = typeof document === "undefined"
    ? undefined
    : document,
): HTMLElement | string {
  if (!doc) return "body";
  return doc.querySelector<HTMLElement>(ADMIN_SURFACE_SELECTOR) ?? "body";
}

/**
 * Stacking order for overlays, one place. Existing hand-rolled layers:
 * Modal 60, ConfirmDialog 70, Toaster 80. Floating content (popover,
 * menu, combobox list) sits above dialogs so it can open from inside one.
 */
export const OVERLAY_Z = {
  dialog: "z-[60]",
  sheet: "z-[60]",
  alertDialog: "z-[70]",
  floating: "z-[75]",
} as const;
