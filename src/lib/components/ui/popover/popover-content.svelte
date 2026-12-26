<script lang="ts">
	import { Popover as PopoverPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 6,
		align = 'start',
		collisionPadding = 8,
		portalProps,
		...restProps
	}: PopoverPrimitive.ContentProps & {
		portalProps?: PopoverPrimitive.PortalProps;
	} = $props();
</script>

<!--
	Non-modal: focus moves into the popover on open and back to the
	trigger on close; Escape and outside clicks close it; Tab moves on
	through the page. For a form that must be finished first, use Dialog.
-->
<PopoverPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<PopoverPrimitive.Content
		bind:ref
		data-slot="popover-content"
		{sideOffset}
		{align}
		{collisionPadding}
		class={cn(
			'w-72 max-w-[calc(100vw-1rem)] rounded-[var(--admin-radius-control)] border border-border bg-popover p-4 text-sm text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
			OVERLAY_Z.floating,
			className
		)}
		{...restProps}
	/>
</PopoverPrimitive.Portal>
