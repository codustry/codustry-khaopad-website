<script lang="ts" module>
	export type ComboboxOption = {
		value: string;
		label: string;
		/** Secondary line (SKU, email). */
		description?: string;
		/** Matched by the filter but not shown. */
		keywords?: string[];
		disabled?: boolean;
	};
</script>

<script lang="ts">
	/**
	 * Single-value searchable select: vendor, product type, category, a
	 * navigation link target. Type to filter, arrows to move, Enter to
	 * pick, Escape to close. With `allowCreate`, a value that matches no
	 * option can be kept as typed (free text with suggestions).
	 *
	 * Built on bits-ui Combobox, so it is a WAI-ARIA combobox with a
	 * listbox popup. `name` posts the value with the surrounding form.
	 */
	import { Combobox as ComboboxPrimitive } from 'bits-ui';
	import { ChevronsUpDown } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import ComboboxInput from './combobox-input.svelte';
	import ComboboxContent from './combobox-content.svelte';
	import ComboboxItem from './combobox-item.svelte';
	import { filterOptions } from './filter';

	let {
		options,
		value = $bindable(''),
		open = $bindable(false),
		id,
		name,
		placeholder,
		disabled = false,
		required = false,
		allowCreate = false,
		emptyText,
		'aria-label': ariaLabel,
		class: className,
		onValueChange
	}: {
		options: ComboboxOption[];
		value?: string;
		open?: boolean;
		/** For a <Label for=…>. */
		id?: string;
		name?: string;
		placeholder?: string;
		disabled?: boolean;
		required?: boolean;
		/** Keep a typed value that matches no option. */
		allowCreate?: boolean;
		emptyText?: string;
		'aria-label'?: string;
		class?: string;
		onValueChange?: (value: string) => void;
	} = $props();

	const labelOf = (v: string) => options.find((o) => o.value === v)?.label ?? v;

	let query = $state('');
	const filtered = $derived(filterOptions(options, query));
	const showCreate = $derived(
		allowCreate &&
			query.trim() !== '' &&
			!options.some((o) => o.label.toLocaleLowerCase() === query.trim().toLocaleLowerCase())
	);

	function handleValueChange(next: string) {
		value = next;
		query = '';
		onValueChange?.(next);
	}
</script>

<ComboboxPrimitive.Root
	type="single"
	bind:open
	{value}
	onValueChange={handleValueChange}
	{name}
	{disabled}
	{required}
	items={options.map((o) => ({ value: o.value, label: o.label, disabled: o.disabled }))}
	onOpenChange={(o) => {
		if (!o) query = '';
	}}
>
	<div class={cn('relative', className)}>
		<ComboboxInput
			{id}
			{placeholder}
			aria-label={ariaLabel}
			defaultValue={value ? labelOf(value) : ''}
			oninput={(e) => (query = e.currentTarget.value)}
		/>
		<ComboboxPrimitive.Trigger
			class="absolute inset-y-0 right-0 flex w-9 items-center justify-center text-muted-foreground focus-visible:outline-none"
			tabindex={-1}
			aria-hidden="true"
		>
			<ChevronsUpDown class="size-4" />
		</ComboboxPrimitive.Trigger>
	</div>
	<ComboboxContent>
		{#if showCreate}
			<ComboboxItem value={query.trim()} label={query.trim()}>
				<span class="truncate">{m.admin_combobox_use_value({ value: query.trim() })}</span>
			</ComboboxItem>
		{/if}
		{#each filtered as option (option.value)}
			<ComboboxItem value={option.value} label={option.label} disabled={option.disabled}>
				<span class="flex min-w-0 flex-col">
					<span class="truncate">{option.label}</span>
					{#if option.description}
						<span class="truncate text-xs text-muted-foreground">{option.description}</span>
					{/if}
				</span>
			</ComboboxItem>
		{:else}
			{#if !showCreate}
				<p class="px-3 py-2 text-sm text-muted-foreground">
					{emptyText ?? m.admin_combobox_empty()}
				</p>
			{/if}
		{/each}
	</ComboboxContent>
</ComboboxPrimitive.Root>
