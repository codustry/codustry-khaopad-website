<script lang="ts">
	import type { HTMLAttributes } from 'svelte/elements';
	import type { WithElementRef } from 'bits-ui';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		children,
		...restProps
	}: WithElementRef<HTMLAttributes<HTMLDivElement>> = $props();
</script>

<!-- pr-14 keeps the title clear of the corner close button. -->
<div
	bind:this={ref}
	data-slot="dialog-header"
	class={cn('flex flex-col gap-1 border-b border-border px-5 py-4 pr-14', className)}
	{...restProps}
>
	{@render children?.()}
</div>
