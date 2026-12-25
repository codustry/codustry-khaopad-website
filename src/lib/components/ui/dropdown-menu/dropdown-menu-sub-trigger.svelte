<script lang="ts">
	import { DropdownMenu as DropdownMenuPrimitive } from 'bits-ui';
	import { ChevronRight } from '@lucide/svelte';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		inset = false,
		children,
		...restProps
	}: DropdownMenuPrimitive.SubTriggerProps & { inset?: boolean } = $props();
</script>

<DropdownMenuPrimitive.SubTrigger
	bind:ref
	data-slot="dropdown-menu-sub-trigger"
	class={cn(
		'flex min-h-11 cursor-default select-none items-center gap-2 rounded-sm px-3 text-sm outline-none data-[highlighted]:bg-accent data-[state=open]:bg-accent sm:min-h-9 sm:px-2 [&_svg]:size-4 [&_svg]:shrink-0',
		inset && 'pl-8',
		className
	)}
	{...restProps}
>
	{@render children?.()}
	<ChevronRight class="ml-auto size-4" aria-hidden="true" />
</DropdownMenuPrimitive.SubTrigger>
