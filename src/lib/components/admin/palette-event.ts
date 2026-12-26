/**
 * Window event that opens the ⌘K command palette. The top bar's search
 * button dispatches it; CommandPalette listens. A separate module so the
 * trigger does not import the palette (which pulls in the nav registry).
 */
export const OPEN_PALETTE_EVENT = "khaopad:open-command-palette";

export function openCommandPalette(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(OPEN_PALETTE_EVENT));
}
