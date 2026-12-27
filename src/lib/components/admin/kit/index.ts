/**
 * The admin kit: every building block an admin screen needs, from one
 * import, with typography, spacing and control sizes from the admin
 * tokens in app.css. Catalogue: /admin/kit. Rules: docs/ADMIN-KIT.md.
 *
 *   import { Page, Card, FormField, TextInput, SaveBar } from '$lib/components/admin/kit';
 *
 * Several pieces predate the kit and keep their files one level up;
 * they are re-exported here under the kit's names (FormField = Field,
 * Section = CardSection, Badge = StatusBadge, StatCard = MetricTile) so
 * existing imports keep working.
 */

// Layout
export { default as Page } from "../Page.svelte";
export { default as Card } from "../Card.svelte";
export { default as Section } from "../CardSection.svelte";
export { default as ResourceLayout } from "../ResourceLayout.svelte";
export { default as Stack } from "./Stack.svelte";
export { default as Inline } from "./Inline.svelte";
export { default as Toolbar } from "./Toolbar.svelte";

// Forms
export { default as FormField } from "../Field.svelte";
export { default as TextInput } from "./TextInput.svelte";
export { default as Textarea } from "./Textarea.svelte";
export { default as Select } from "../Select.svelte";
export { default as SwitchRow } from "./SwitchRow.svelte";
export { default as CheckboxRow } from "../CheckboxRow.svelte";
export { default as SaveBar } from "../SaveBar.svelte";

// Data
export { default as DataTable } from "../DataTable.svelte";
export { default as IndexTable } from "../IndexTable.svelte";
export { default as TableToolbar } from "../TableToolbar.svelte";
export { default as DescriptionList } from "./DescriptionList.svelte";
export { default as List } from "./List.svelte";
export { default as ListRow } from "./ListRow.svelte";
export { default as StatCard } from "../MetricTile.svelte";
export { default as Badge } from "../StatusBadge.svelte";

// Feedback and actions
export { default as EmptyState } from "../EmptyState.svelte";
export { default as Banner } from "../Banner.svelte";
export { default as LinkAction } from "./LinkAction.svelte";
export { default as ActionMenu } from "../ActionMenu.svelte";

export type { FieldWidth } from "./TextInput.svelte";
export type { PageWidth } from "../PageShell.svelte";
export type { StackGap } from "./Stack.svelte";
export type { DescriptionItem } from "./DescriptionList.svelte";
export type { FieldControlAttrs } from "../Field.svelte";
export type { Column } from "../DataTable.svelte";
