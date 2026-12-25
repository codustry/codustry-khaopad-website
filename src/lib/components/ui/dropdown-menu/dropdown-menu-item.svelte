<script lang="ts">
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		variant = 'default',
		inset = false,
		...restProps
	}: DropdownMenuPrimitive.ItemProps & {
		/** `destructive` = Delete, Archive: critical text, never the first item. */
		variant?: 'default' | 'destructive';
		/** Indent to line up with items that have a leading icon. */
		inset?: boolean;
	} = $props();
</script>

<!-- 44px rows on touch, 36px from sm up (the Button size scale). -->
<DropdownMenuPrimitive.Item
	bind:ref
	data-slot="dropdown-menu-item"
	data-variant={variant}
	class={cn(
		'relative flex min-h-11 cursor-default select-none items-center gap-2 rounded-sm px-3 text-sm outline-none data-[disabled]:pointer-events-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:opacity-50 sm:min-h-9 sm:px-2 [&_svg]:size-4 [&_svg]:shrink-0',
		variant === 'destructive' &&
			'text-[color:var(--admin-critical-text)] data-[highlighted]:bg-[color:var(--admin-critical-subdued)] data-[highlighted]:text-[color:var(--admin-critical-text)]',
		inset && 'pl-8',
		className
	)}
	{...restProps}
/>
