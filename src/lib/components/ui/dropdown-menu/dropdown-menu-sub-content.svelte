<script lang="ts">
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: DropdownMenuPrimitive.SubContentProps = $props();
</script>

<DropdownMenuPrimitive.SubContent
	bind:ref
	data-slot="dropdown-menu-sub-content"
	class={cn(
		'min-w-[10rem] rounded-[var(--admin-radius-control)] border border-border bg-popover p-1 text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none',
		OVERLAY_Z.floating,
		className
	)}
	{...restProps}
/>
