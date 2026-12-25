<script lang="ts">
	import { AlertDialog as AlertDialogPrimitive, type WithoutChildrenOrChild } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		portalProps,
		onOpenAutoFocus,
		children,
		...restProps
	}: WithoutChildrenOrChild<AlertDialogPrimitive.ContentProps> & {
		portalProps?: AlertDialogPrimitive.PortalProps;
		children: Snippet;
	} = $props();
</script>

<!--
	An alert dialog interrupts: outside clicks do NOT dismiss it (only
	Cancel, Action or Escape), and focus lands on Cancel by default so a
	stray Enter never confirms a destructive action.
-->
<AlertDialogPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<AlertDialogPrimitive.Overlay
		data-slot="alert-dialog-overlay"
		class={cn(
			'fixed inset-0 bg-black/40 transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
			OVERLAY_Z.alertDialog
		)}
	/>
	<AlertDialogPrimitive.Content
		bind:ref
		data-slot="alert-dialog-content"
		class={cn(
			'fixed inset-x-4 bottom-4 mx-auto flex max-w-md flex-col gap-4 rounded-[var(--admin-radius-card)] border border-border bg-popover p-5 text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none transition-[opacity,translate] duration-150 ease-out starting:translate-y-4 starting:opacity-0 motion-reduce:transition-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:w-full sm:-translate-x-1/2 sm:-translate-y-1/2 sm:starting:translate-y-[-48%]',
			OVERLAY_Z.alertDialog,
			className
		)}
		onOpenAutoFocus={(e) => {
			onOpenAutoFocus?.(e);
			if (e.defaultPrevented) return;
			// Land on Cancel, never on the destructive action.
			const cancel = ref?.querySelector<HTMLElement>('[data-slot="alert-dialog-cancel"]');
			if (cancel) {
				e.preventDefault();
				cancel.focus();
			}
		}}
		{...restProps}
	>
		{@render children?.()}
	</AlertDialogPrimitive.Content>
</AlertDialogPrimitive.Portal>
