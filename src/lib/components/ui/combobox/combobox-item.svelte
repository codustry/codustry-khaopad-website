<script lang="ts">
	import { Combobox as ComboboxPrimitive, type WithoutChild } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { Check } from '@lucide/svelte';
	import { cn } from '$lib/utils';

	let {
		ref = $bindable(null),
		class: className,
		value,
		label,
		children: childrenProp,
		...restProps
	}: WithoutChild<Omit<ComboboxPrimitive.ItemProps, 'children'>> & {
		children?: Snippet<[{ selected: boolean; highlighted: boolean }]>;
	} = $props();
</script>

<ComboboxPrimitive.Item
	bind:ref
	{value}
	{label}
	data-slot="combobox-item"
	class={cn(
		'relative flex min-h-11 w-full cursor-default select-none items-center gap-2 rounded-sm py-1.5 pl-8 pr-3 text-sm outline-none data-[disabled]:pointer-events-none data-[highlighted]:bg-accent data-[highlighted]:text-accent-foreground data-[disabled]:opacity-50 sm:min-h-9 sm:pr-2',
		className
	)}
	{...restProps}
>
	{#snippet children({ selected, highlighted })}
		<span class="absolute left-2 flex size-4 items-center justify-center" aria-hidden="true">
			{#if selected}
				<Check class="size-4" />
			{/if}
		</span>
		{#if childrenProp}
			{@render childrenProp({ selected, highlighted })}
		{:else}
			<span class="truncate">{label ?? value}</span>
		{/if}
	{/snippet}
</ComboboxPrimitive.Item>
