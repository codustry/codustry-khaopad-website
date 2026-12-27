<script lang="ts">
	/**
	 * An on/off setting as one row: label (and help) on the left, the
	 * switch on the right, the whole row is the tap target (44px on
	 * phones). A native checkbox underneath, so the form posts `name=on`
	 * like any checkbox. For picking items from a list use `CheckboxRow`.
	 *
	 * Same label type as a `FormField` label, so a switch never reads
	 * bigger or bolder than the fields around it.
	 */
	import CheckboxRow from '../CheckboxRow.svelte';
	import type { ComponentProps } from 'svelte';

	type Props = Omit<ComponentProps<typeof CheckboxRow>, 'switch'>;
	let { checked = $bindable(false), ...rest }: Props = $props();
</script>

<CheckboxRow switch bind:checked {...rest} />
