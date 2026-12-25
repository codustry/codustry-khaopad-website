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

<!--
	Phones: full-width buttons stacked with the primary on top (reverse
	order, so markup stays "secondary, primary" for reading order).
	sm+: right-aligned row. Bottom inset clears the home indicator.
-->
<div
	bind:this={ref}
	data-slot="dialog-footer"
	class={cn(
		'flex flex-col-reverse gap-2 border-t border-border px-5 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:flex-row sm:justify-end sm:pb-3',
		className
	)}
	{...restProps}
>
	{@render children?.()}
</div>
