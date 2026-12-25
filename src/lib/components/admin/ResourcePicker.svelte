<script lang="ts">
	/**
	 * Pick products, collections, customers (or any list) in a modal:
	 * search, checkbox rows with thumbnails, "n selected", Cancel / Add.
	 * The Polaris resource picker pattern, used by collections, discounts
	 * and draft orders once those screens adopt it.
	 *
	 * Data comes either as `items` (filtered here) or from `load(query)`
	 * (server search, debounced). The selection is only handed back on
	 * confirm, so Cancel and Escape leave the caller's state untouched.
	 *
	 * Skeleton: no paging yet. `load` should return the first page of
	 * matches (50 is plenty for a picker).
	 */
	import { untrack } from 'svelte';
	import { Search, Image as ImageIcon } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui';
	import { filterOptions } from '$lib/components/ui/combobox/filter';
	import {
		canSelectMore,
		toggleAllVisible,
		toggleSelection,
		visibleSelectionState,
		type PickerItem
	} from './resource-picker';

	let {
		open = $bindable(false),
		title,
		items = [],
		load,
		selected = [],
		multiple = true,
		max,
		searchLabel,
		confirmLabel,
		onConfirm
	}: {
		open?: boolean;
		title: string;
		items?: PickerItem[];
		/** Server search; overrides local filtering of `items`. */
		load?: (query: string) => Promise<PickerItem[]>;
		/** Initial selection each time the picker opens. */
		selected?: string[];
		multiple?: boolean;
		max?: number;
		searchLabel?: string;
		confirmLabel?: string;
		onConfirm: (ids: string[], items: PickerItem[]) => void;
	} = $props();

	const uid = $props.id();
	let query = $state('');
	let draft = $state<string[]>([]);
	let remote = $state<PickerItem[] | null>(null);
	let loading = $state(false);
	let loadError = $state(false);
	/**
	 * Every item seen this session, so confirm can return full objects.
	 * A lookup cache, not UI state: nothing renders from it.
	 */
	// eslint-disable-next-line svelte/prefer-svelte-reactivity
	const seen = new Map<string, PickerItem>();

	const rules = $derived({ multiple, max });
	const visible = $derived(load ? (remote ?? []) : filterOptions(
		items.map((i) => ({ ...i, label: i.title })),
		query
	));
	const allState = $derived(visibleSelectionState(draft, visible));

	// Reset to the caller's selection every time the picker opens.
	$effect(() => {
		if (open) {
			untrack(() => {
				draft = [...selected];
				query = '';
				remote = null;
			});
		}
	});

	// Debounced server search.
	$effect(() => {
		if (!open || !load) return;
		const q = query;
		const loader = load;
		loading = true;
		loadError = false;
		const timer = setTimeout(async () => {
			try {
				const result = await loader(q);
				if (q === query) remote = result;
			} catch {
				if (q === query) loadError = true;
			} finally {
				if (q === query) loading = false;
			}
		}, 200);
		return () => clearTimeout(timer);
	});

	$effect(() => {
		for (const item of visible) seen.set(item.id, item);
	});

	function confirm() {
		for (const item of items) seen.set(item.id, item);
		const picked = draft.map((id) => seen.get(id)).filter((i): i is PickerItem => !!i);
		onConfirm([...draft], picked);
		open = false;
	}
</script>

<Dialog.Root bind:open>
	<Dialog.Content size="lg" class="sm:h-[min(40rem,85dvh)]">
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
		</Dialog.Header>

		<div class="border-b border-border px-5 py-3">
			<label for="{uid}-search" class="sr-only">{searchLabel ?? m.admin_search()}</label>
			<div class="relative">
				<Search
					class="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
					aria-hidden="true"
				/>
				<input
					id="{uid}-search"
					type="search"
					bind:value={query}
					placeholder={searchLabel ?? m.admin_search()}
					autocomplete="off"
					class="flex h-11 w-full rounded-md border border-input bg-background py-1 pl-9 pr-3 text-sm placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
				/>
			</div>
		</div>

		<Dialog.Body class="px-0 py-0">
			{#if multiple && visible.length > 0}
				<label
					class="flex min-h-11 items-center gap-3 border-b border-border px-5 text-xs font-medium text-muted-foreground"
				>
					<input
						type="checkbox"
						class="h-4 w-4 rounded border-input"
						checked={allState === 'all'}
						indeterminate={allState === 'some'}
						onchange={() => (draft = toggleAllVisible(draft, visible, rules))}
					/>
					{m.admin_picker_select_visible()}
				</label>
			{/if}

			<div aria-live="polite" aria-busy={loading}>
				{#if loading && visible.length === 0}
					<p class="px-5 py-8 text-center text-sm text-muted-foreground">{m.admin_picker_loading()}</p>
				{:else if loadError}
					<p class="px-5 py-8 text-center text-sm text-[color:var(--admin-critical-text)]">
						{m.admin_picker_error()}
					</p>
				{:else if visible.length === 0}
					<p class="px-5 py-8 text-center text-sm text-muted-foreground">{m.admin_combobox_empty()}</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each visible as item (item.id)}
							{@const checked = draft.includes(item.id)}
							{@const blocked = !checked && !canSelectMore(draft, rules)}
							<li>
								<label
									class="flex min-h-14 cursor-pointer items-center gap-3 px-5 py-2 hover:bg-accent/50 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-50"
								>
									<input
										type={multiple ? 'checkbox' : 'radio'}
										name="{uid}-pick"
										class="h-4 w-4 shrink-0 rounded border-input"
										{checked}
										disabled={item.disabled || blocked}
										onchange={() => (draft = toggleSelection(draft, item.id, rules))}
									/>
									<span
										class="flex h-10 w-10 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted"
									>
										{#if item.thumbnailUrl}
											<img src={item.thumbnailUrl} alt="" class="h-full w-full object-cover" loading="lazy" />
										{:else}
											<ImageIcon class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
										{/if}
									</span>
									<span class="min-w-0 flex-1">
										<span class="block truncate text-sm font-medium">{item.title}</span>
										{#if item.subtitle}
											<span class="block truncate text-xs text-muted-foreground">{item.subtitle}</span>
										{/if}
									</span>
								</label>
							</li>
						{/each}
					</ul>
				{/if}
			</div>
		</Dialog.Body>

		<Dialog.Footer class="sm:items-center sm:justify-between">
			<p class="text-sm text-muted-foreground" aria-live="polite">
				{m.admin_picker_selected({ count: String(draft.length) })}
			</p>
			<div class="flex flex-col-reverse gap-2 sm:flex-row">
				<Dialog.Close class="inline-flex h-11 items-center justify-center rounded-md border border-input bg-background px-4 text-sm font-medium hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9">
					{m.admin_cancel()}
				</Dialog.Close>
				<Button type="button" onclick={confirm}>
					{confirmLabel ?? m.admin_picker_confirm()}
				</Button>
			</div>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>
