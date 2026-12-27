<script lang="ts">
	/**
	 * Filter chips (IndexTable v2, Polaris "filters" pattern).
	 *
	 * - From `sm` up each filter is a chip. An inactive chip reads
	 *   "Payment ▾"; an active one reads "Payment: Paid" with its own
	 *   clear button. The chip opens a Popover with a native radio group,
	 *   so arrow keys, Space and screen-reader grouping come for free.
	 * - Filters marked `pinned: false` hide behind "Add filter" until they
	 *   are used, which keeps a long filter list from crowding the bar.
	 * - Below `sm` one "Filters (n)" button opens a bottom Sheet with every
	 *   filter stacked, the phone pattern from the Shopify app.
	 * - `type: 'date'` adds From / To inputs that write a custom range as
	 *   `YYYY-MM-DD..YYYY-MM-DD` to the same parameter as the presets.
	 *
	 * State stays in the URL: this component only calls `onChange`.
	 */
	import { page } from '$app/state';
	import { ChevronDown, Plus, SlidersHorizontal, X } from '@lucide/svelte';
	import * as Popover from '$lib/components/ui/popover';
	import * as Sheet from '$lib/components/ui/sheet';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import type { Filter } from './TableToolbar.svelte';

	let {
		filters,
		onChange,
		onClearAll
	}: {
		filters: Filter[];
		onChange: (param: string, value: string) => void;
		onClearAll: () => void;
	} = $props();

	const RANGE = /^(\d{4}-\d{2}-\d{2})?\.\.(\d{4}-\d{2}-\d{2})?$/;

	const valueOf = (f: Filter) => page.url.searchParams.get(f.param) ?? '';

	function valueLabel(f: Filter, value: string): string {
		const opt = f.options.find((o) => o.value === value);
		if (opt) return opt.label;
		const range = RANGE.exec(value);
		if (f.type === 'date' && range) return `${range[1] ?? '…'} – ${range[2] ?? '…'}`;
		return value;
	}

	/** Filters added from "Add filter" this session but not yet set. */
	let added = $state<string[]>([]);
	const visible = $derived(
		filters.filter((f) => f.pinned !== false || valueOf(f) || added.includes(f.param))
	);
	const hidden = $derived(filters.filter((f) => !visible.includes(f)));
	const activeCount = $derived(filters.filter((f) => valueOf(f)).length);

	let openParam = $state<string | null>(null);
	let addOpen = $state(false);
	let sheetOpen = $state(false);

	// Custom-range drafts, keyed by param.
	let rangeFrom = $state<Record<string, string>>({});
	let rangeTo = $state<Record<string, string>>({});

	function seedRange(f: Filter) {
		const r = RANGE.exec(valueOf(f));
		rangeFrom[f.param] = r?.[1] ?? '';
		rangeTo[f.param] = r?.[2] ?? '';
	}

	function choose(f: Filter, value: string) {
		onChange(f.param, value);
		openParam = null;
	}

	function applyRange(f: Filter) {
		const from = rangeFrom[f.param] ?? '';
		const to = rangeTo[f.param] ?? '';
		if (!from && !to) return;
		choose(f, `${from}..${to}`);
	}

	function addFilter(f: Filter) {
		added = [...added, f.param];
		addOpen = false;
		// Open the new chip once it has rendered.
		queueMicrotask(() => (openParam = f.param));
	}

	const chipBase =
		'type-body inline-flex h-11 items-center gap-1 rounded-full border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8';
</script>

{#snippet options(f: Filter, idPrefix: string)}
	{@const current = valueOf(f)}
	<fieldset class="space-y-1">
		<legend class="type-help type-medium mb-1 text-muted-foreground">{f.label}</legend>
		<label class="flex min-h-11 cursor-pointer items-center gap-2 rounded px-1 hover:bg-muted md:min-h-8">
			<input
				type="radio"
				name="{idPrefix}-{f.param}"
				value=""
				checked={current === ''}
				onchange={() => choose(f, '')}
				class="h-4 w-4 accent-primary"
			/>
			{m.admin_filter_any()}
		</label>
		{#each f.options as opt (opt.value)}
			<label
				class="flex min-h-11 cursor-pointer items-center gap-2 rounded px-1 hover:bg-muted md:min-h-8"
			>
				<input
					type="radio"
					name="{idPrefix}-{f.param}"
					value={opt.value}
					checked={current === opt.value}
					onchange={() => choose(f, opt.value)}
					class="h-4 w-4 accent-primary"
				/>
				{opt.label}
			</label>
		{/each}
	</fieldset>
	{#if f.type === 'date'}
		<form
			class="mt-3 space-y-2 border-t border-border pt-3"
			onsubmit={(e) => {
				e.preventDefault();
				applyRange(f);
			}}
		>
			<p class="type-help type-medium text-muted-foreground">{m.admin_filter_custom_range()}</p>
			<div class="grid grid-cols-2 gap-2">
				<label class="type-caption space-y-1">
					<span class="text-muted-foreground">{m.admin_filter_from()}</span>
					<input
						type="date"
						bind:value={rangeFrom[f.param]}
						class="type-control h-11 w-full rounded-md border border-input bg-background px-2 md:h-9"
					/>
				</label>
				<label class="type-caption space-y-1">
					<span class="text-muted-foreground">{m.admin_filter_to()}</span>
					<input
						type="date"
						bind:value={rangeTo[f.param]}
						class="type-control h-11 w-full rounded-md border border-input bg-background px-2 md:h-9"
					/>
				</label>
			</div>
			<div class="flex justify-end">
				<Button type="submit" size="sm" variant="outline">{m.admin_filter_apply()}</Button>
			</div>
		</form>
	{/if}
{/snippet}

<!-- Phones: one button, all filters in a bottom sheet. -->
<div class="sm:hidden">
	<Sheet.Root
		bind:open={sheetOpen}
		onOpenChange={(open) => {
			if (open) for (const f of filters) if (f.type === 'date') seedRange(f);
		}}
	>
		<Sheet.Trigger
			class={cn(
				'type-body type-medium inline-flex h-11 items-center gap-2 rounded-md border border-input bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
				activeCount > 0 && 'border-foreground/40'
			)}
		>
			<SlidersHorizontal class="h-4 w-4" aria-hidden="true" />
			{activeCount > 0 ? m.admin_filters_count({ count: String(activeCount) }) : m.admin_filters()}
		</Sheet.Trigger>
		<Sheet.Content>
			<Sheet.Header>
				<Sheet.Title>{m.admin_filters()}</Sheet.Title>
			</Sheet.Header>
			<Sheet.Body class="space-y-5">
				{#each filters as f (f.param)}
					<div>{@render options(f, 'sheet')}</div>
				{/each}
			</Sheet.Body>
			<Sheet.Footer>
				{#if activeCount > 0}
					<Button variant="ghost" onclick={onClearAll}>{m.admin_filter_clear_all()}</Button>
				{/if}
				<Sheet.Close class="type-body type-medium inline-flex h-11 items-center justify-center rounded-md bg-primary px-4 text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
					{m.admin_done()}
				</Sheet.Close>
			</Sheet.Footer>
		</Sheet.Content>
	</Sheet.Root>
</div>

<!-- sm and up: chips. -->
<div class="hidden flex-wrap items-center gap-2 sm:flex" role="group" aria-label={m.admin_filters()}>
	{#each visible as f (f.param)}
		{@const value = valueOf(f)}
		<div class="inline-flex items-center">
			<Popover.Root
				open={openParam === f.param}
				onOpenChange={(open) => {
					openParam = open ? f.param : openParam === f.param ? null : openParam;
					if (open && f.type === 'date') seedRange(f);
				}}
			>
				<Popover.Trigger
					class={cn(
						chipBase,
						value
							? 'rounded-r-none border-r-0 border-foreground/30 bg-muted font-medium'
							: 'border-dashed border-input text-muted-foreground hover:text-foreground'
					)}
				>
					{#if value}
						<span>{f.label}: {valueLabel(f, value)}</span>
					{:else}
						<span>{f.label}</span>
						<ChevronDown class="h-3.5 w-3.5" aria-hidden="true" />
					{/if}
				</Popover.Trigger>
				<Popover.Content class="w-64">
					{@render options(f, 'chip')}
				</Popover.Content>
			</Popover.Root>
			{#if value}
				<button
					type="button"
					onclick={() => onChange(f.param, '')}
					aria-label={m.admin_filter_clear_named({ label: f.label })}
					class="inline-flex h-11 items-center rounded-r-full border border-l-0 border-foreground/30 bg-muted pl-1 pr-2 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
				>
					<X class="h-3.5 w-3.5" aria-hidden="true" />
				</button>
			{/if}
		</div>
	{/each}

	{#if hidden.length > 0}
		<Popover.Root bind:open={addOpen}>
			<Popover.Trigger
				class="type-body inline-flex h-11 items-center gap-1 rounded-full px-2 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
			>
				<Plus class="h-3.5 w-3.5" aria-hidden="true" />
				{m.admin_filter_add()}
			</Popover.Trigger>
			<Popover.Content class="w-56 p-1">
				<ul>
					{#each hidden as f (f.param)}
						<li>
							<button
								type="button"
								onclick={() => addFilter(f)}
								class="type-body flex min-h-11 w-full items-center rounded px-3 md:min-h-9 text-left hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								{f.label}
							</button>
						</li>
					{/each}
				</ul>
			</Popover.Content>
		</Popover.Root>
	{/if}

	{#if activeCount > 1}
		<button
			type="button"
			onclick={onClearAll}
			class="type-body type-medium h-11 rounded px-2 underline-offset-4 md:h-8 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
		>
			{m.admin_filter_clear_all()}
		</button>
	{/if}
</div>
