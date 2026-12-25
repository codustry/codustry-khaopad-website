<script lang="ts">
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		sideOffset = 4,
		align = 'end',
		collisionPadding = 8,
		portalProps,
		...restProps
	}: DropdownMenuPrimitive.ContentProps & {
		portalProps?: DropdownMenuPrimitive.PortalProps;
	} = $props();
</script>

<!--
	WAI-ARIA menu: arrow keys move, Home/End jump, typing a letter jumps
	to the matching item, Enter/Space activates, Escape closes and returns
	focus to the trigger.
-->
<DropdownMenuPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<DropdownMenuPrimitive.Content
		bind:ref
		data-slot="dropdown-menu-content"
		{sideOffset}
		{align}
		{collisionPadding}
		class={cn(
			'min-w-[12rem] max-w-[min(18rem,calc(100vw-1rem))] overflow-y-auto rounded-[var(--admin-radius-control)] border border-border bg-popover p-1 text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
			OVERLAY_Z.floating,
			className
		)}
		{...restProps}
	/>
</DropdownMenuPrimitive.Portal>
