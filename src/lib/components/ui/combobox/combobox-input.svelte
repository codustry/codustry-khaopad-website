<script lang="ts">
	import { Combobox as ComboboxPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: ComboboxPrimitive.InputProps = $props();
</script>

<!-- Same box as <Input>: 44px on touch, 36px from sm up. -->
<ComboboxPrimitive.Input
	bind:ref
	data-slot="combobox-input"
	class={cn(
		'flex h-11 w-full rounded-md border border-input bg-background px-3 py-1 pr-9 text-base shadow-xs md:text-sm transition-colors placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50 sm:h-9',
		className
	)}
	{...restProps}
/>
