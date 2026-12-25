<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import type { WithElementRef } from 'bits-ui';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		inset = false,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> & { inset?: boolean } = $props();
</script>

<!--
	A plain heading row. For a labelled group of items use
	<DropdownMenu.Group> with <DropdownMenu.GroupHeading>, which bits-ui
	wires up with aria-labelledby. Sentence case, never uppercase.
-->
<div
	bind:this={ref}
	data-slot="dropdown-menu-label"
	class={cn('px-2 py-1.5 text-xs font-medium text-muted-foreground', inset && 'pl-8', className)}
	{...restProps}
>
	{@render children?.()}
</div>
