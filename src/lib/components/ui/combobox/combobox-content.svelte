<script lang="ts">
	import { Combobox as ComboboxPrimitive, type WithoutChild } from 'bits-ui';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 4,
		collisionPadding = 8,
		portalProps,
		children,
		...restProps
	}: WithoutChild<ComboboxPrimitive.ContentProps> & {
		portalProps?: ComboboxPrimitive.PortalProps;
	} = $props();
</script>

<ComboboxPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<ComboboxPrimitive.Content
		bind:ref
		data-slot="combobox-content"
		{sideOffset}
		{collisionPadding}
		class={cn(
			'max-h-[min(20rem,var(--bits-combobox-content-available-height))] w-[var(--bits-combobox-anchor-width)] min-w-[12rem] overflow-hidden rounded-[var(--admin-radius-control)] border border-border bg-popover text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none',
			OVERLAY_Z.floating,
			className
		)}
		{...restProps}
	>
		<ComboboxPrimitive.Viewport class="max-h-[inherit] overflow-y-auto p-1">
			{@render children?.()}
		</ComboboxPrimitive.Viewport>
	</ComboboxPrimitive.Content>
</ComboboxPrimitive.Portal>
