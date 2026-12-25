<script lang="ts">
	import { AlertDialog as AlertDialogPrimitive } from 'bits-ui';
	import { buttonVariants, type ButtonVariant } from '../button';
	import { cn } from '$lib/utils';
	import { getAlertDialogContext } from './context';

	let {
		ref = $bindable(null),
		class: className,
		variant = 'default',
		onclick,
		...restProps
	}: AlertDialogPrimitive.ActionProps & { variant?: ButtonVariant } = $props();

	const ctx = getAlertDialogContext();
</script>

<!-- Closes the dialog after `onclick`, unless it calls preventDefault() (e.g. to show a pending state). -->
<AlertDialogPrimitive.Action
	bind:ref
	data-slot="alert-dialog-action"
	class={cn(buttonVariants({ variant }), className)}
	onclick={(e) => {
		onclick?.(e);
		if (!e.defaultPrevented) ctx?.close();
	}}
	{...restProps}
/>
