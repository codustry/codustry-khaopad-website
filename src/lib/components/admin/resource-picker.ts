/**
 * Selection rules for ResourcePicker, kept out of the component so they
 * can be unit-tested without a DOM.
 */
export type PickerItem = {
  id: string;
  title: string;
  /** Second line: SKU, price, email, slug. */
  subtitle?: string;
  /** Absolute or root-relative image URL for a 40px thumbnail. */
  thumbnailUrl?: string;
  /** Extra text matched by search but not shown. */
  keywords?: string[];
  disabled?: boolean;
};

export type SelectionRules = {
  multiple: boolean;
  /** Upper bound for multiple selection; unset = unlimited. */
  max?: number;
};

/** Toggle one id. Single mode replaces; multiple mode respects `max`. */
export function toggleSelection(
  selected: readonly string[],
  id: string,
  rules: SelectionRules,
): string[] {
  if (selected.includes(id)) return selected.filter((s) => s !== id);
  if (!rules.multiple) return [id];
  if (rules.max !== undefined && selected.length >= rules.max)
    return [...selected];
  return [...selected, id];
}

/**
 * Header checkbox: select every visible, enabled item (up to `max`), or
 * clear the visible ones when they are all selected already. Items
 * selected under a different search stay selected.
 */
export function toggleAllVisible(
  selected: readonly string[],
  visible: readonly PickerItem[],
  rules: SelectionRules,
): string[] {
  const ids = visible.filter((i) => !i.disabled).map((i) => i.id);
  const allOn = ids.length > 0 && ids.every((id) => selected.includes(id));
  if (allOn) return selected.filter((id) => !ids.includes(id));
  const next = [...selected];
  for (const id of ids) {
    if (next.includes(id)) continue;
    if (rules.max !== undefined && next.length >= rules.max) break;
    next.push(id);
  }
  return next;
}

export type VisibleState = "none" | "some" | "all";

export function visibleSelectionState(
  selected: readonly string[],
  visible: readonly PickerItem[],
): VisibleState {
  const ids = visible.filter((i) => !i.disabled).map((i) => i.id);
  const on = ids.filter((id) => selected.includes(id)).length;
  if (on === 0) return "none";
  return on === ids.length ? "all" : "some";
}

/** Can another item be added without passing `max`? */
export function canSelectMore(
  selected: readonly string[],
  rules: SelectionRules,
): boolean {
  return (
    !rules.multiple || rules.max === undefined || selected.length < rules.max
  );
}
