/**
 * The admin design system.
 *
 * Import from here rather than reaching for individual files, so a
 * component can be relocated without touching 41 call sites.
 */
export { default as PageShell } from "./PageShell.svelte";
export { default as PageHeader } from "./PageHeader.svelte";
export { default as DataTable } from "./DataTable.svelte";
export { default as StatusBadge } from "./StatusBadge.svelte";
export { default as MetricTile } from "./MetricTile.svelte";
export { default as EmptyState } from "./EmptyState.svelte";
export { default as TrendChart } from "./TrendChart.svelte";
export { default as Sparkline } from "./Sparkline.svelte";
export { default as ThemeToggle } from "./ThemeToggle.svelte";
export { default as SaveBar } from "./SaveBar.svelte";
export { default as TableToolbar } from "./TableToolbar.svelte";
export { default as Page } from "./Page.svelte";
export { default as Card } from "./Card.svelte";
export { default as CardSection } from "./CardSection.svelte";
export { default as ResourceLayout } from "./ResourceLayout.svelte";
export { default as SettingsLayout } from "./SettingsLayout.svelte";
export { default as SettingsSection } from "./SettingsSection.svelte";
export { default as ActionMenu } from "./ActionMenu.svelte";
export { default as ConfirmDialog } from "./ConfirmDialog.svelte";
export { default as Chip } from "./Chip.svelte";
export { default as Banner } from "./Banner.svelte";
export { default as Field } from "./Field.svelte";
export { default as FormField } from "./Field.svelte";
export { default as Select } from "./Select.svelte";
export { default as IndexTable } from "./IndexTable.svelte";
export { default as LocaleTabs } from "./LocaleTabs.svelte";
export { default as MediaField } from "./MediaField.svelte";
export { default as ResourcePicker } from "./ResourcePicker.svelte";
export { default as SkeletonRows } from "./SkeletonRows.svelte";
export { default as Thumbnail } from "./Thumbnail.svelte";
export { default as FilterChips } from "./FilterChips.svelte";
export { default as ChipInput } from "./ChipInput.svelte";
export { default as CheckboxRow } from "./CheckboxRow.svelte";
// Admin kit additions (the full kit barrel is ./kit).
export { default as Stack } from "./kit/Stack.svelte";
export { default as Inline } from "./kit/Inline.svelte";
export { default as Toolbar } from "./kit/Toolbar.svelte";
export { default as TextInput } from "./kit/TextInput.svelte";
export { default as Textarea } from "./kit/Textarea.svelte";
export { default as SwitchRow } from "./kit/SwitchRow.svelte";
export { default as DescriptionList } from "./kit/DescriptionList.svelte";
export { default as List } from "./kit/List.svelte";
export { default as ListRow } from "./kit/ListRow.svelte";
export { default as LinkAction } from "./kit/LinkAction.svelte";
export type { Filter, FilterOption } from "./TableToolbar.svelte";
export type { IndexView, SavedIndexView } from "./IndexTable.svelte";
export type { LocaleTab, LocaleTabState } from "./LocaleTabs.svelte";
export type { PickerItem } from "./resource-picker";

// CommandPalette is deliberately NOT exported here.
//
// It imports `sidebar-nav`, which imports the plugin registrations, whose
// module-eval `registerNavGroup()` calls run during `sidebar-nav`'s own
// initialization. Re-exporting the palette from this barrel puts that
// whole chain behind every `$lib/components/admin` import — so any of the
// 41 admin pages would drag it in, and the cycle resolves with
// `registerNavGroup` still undefined:
//
//   TypeError: registerNavGroup is not a function
//
// Same failure class as the `let _registry` TDZ crash in #134. The layout
// imports the palette directly from its own file, which keeps the cycle
// from ever forming.

export { DirtyState, guardUnsavedChanges } from "./dirty-state.svelte";
export {
  confirmAction,
  confirmSubmit,
  type ConfirmOptions,
} from "./confirm.svelte";
export {
  toast,
  enhanceWithToast,
  submitAction,
  type ToastOptions,
  type ToastTone,
} from "./toast.svelte";

export type { ShellWidth } from "./PageShell.svelte";
export type { Crumb } from "./PageHeader.svelte";
export type { Column, SortDirection } from "./DataTable.svelte";
export type { MetricTone } from "./MetricTile.svelte";
export { type TrendPoint, niceCeil } from "./TrendChart.svelte";
export { type StatusTone, toneForStatus } from "./StatusBadge.svelte";
export {
  STATUS_MAP,
  statusLabel,
  statusTone,
  type BadgeTone,
  type StatusDomain,
} from "./status-map";
export type { MenuAction } from "./ActionMenu.svelte";
export type { FieldControlAttrs } from "./Field.svelte";
export { theme, type Theme, type ResolvedTheme } from "./theme.svelte";
