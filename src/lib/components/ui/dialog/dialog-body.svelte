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

<!-- The only scrolling part: header and footer stay put on long forms. -->
<div
	bind:this={ref}
	data-slot="dialog-body"
	class={cn('min-h-0 flex-1 overflow-y-auto px-5 py-4 text-sm', className)}
	{...restProps}
>
	{@render children?.()}
</div>
