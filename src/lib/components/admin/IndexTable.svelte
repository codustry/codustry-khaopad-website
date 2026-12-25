<script lang="ts" module>
	/** One saved view: a tab that sets `param` to `value` ("" = All). */
	export type IndexView = { label: string; value: string; count?: number };
</script>

<script lang="ts" generics="T">
	/**
	 * The admin index page: one card holding view tabs, the search /
	 * filter toolbar, the table and the pagination footer (SPEC §3.5).
	 *
	 * Composes `TableToolbar` and `DataTable` rather than replacing them,
	 * so screens that still use those directly keep working.
	 *
	 * - **Tabs** are links that set one query parameter (default
	 *   `status`). They replace the native "Status:" select, so a view is
	 *   linkable and survives reload, and the count is visible up front.
	 * - **Pagination** shows "1–50 of 214" with previous / next links that
	 *   keep every other query parameter.
	 * - **Empty states** render inside the card. `empty` is for "no records
	 *   yet"; when a search, filter or non-All tab is active the card shows
	 *   "no results" with a clear-filters link instead, because "you have
	 *   no articles" on a filtered view reads like data loss.
	 * - **Phones** get a stacked list instead of a sideways-scrolling table:
	 *   the first column, then the `secondary` columns on a second line,
	 *   with `end` columns (the row menu) on the right.
	 */
	import { navigating, page as pageState } from '$app/state';
	import { onDestroy } from 'svelte';
	import { createDelayedFlag } from './delayed-flag';
	import SkeletonRows from './SkeletonRows.svelte';
	import * as m from '$lib/paraglide/messages';
	import { pageHref } from '$lib/pagination';
	import { cn } from '$lib/utils';
	import { ChevronLeft, ChevronRight } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import DataTable, { type Column, type SortDirection } from './DataTable.svelte';
	import TableToolbar, { type Filter } from './TableToolbar.svelte';

	let {
		columns,
		rows,
		getKey,
		rowHref,
		caption,
		views,
		viewParam = 'status',
		searchParam = 'q',
		searchPlaceholder,
		search = true,
		filters = [],
		sortKey,
		sortDir = 'asc',
		onSort,
		selectable = false,
		selected = [],
		onSelectionChange,
		bulkActions,
		page = 1,
		pageSize = 50,
		total,
		empty,
		toolbarExtra,
		loading = false
	}: {
		columns: Column<T>[];
		rows: T[];
		getKey: (row: T) => string;
		rowHref?: (row: T) => string;
		caption?: string;
		views?: IndexView[];
		viewParam?: string;
		searchParam?: string;
		searchPlaceholder?: string;
		/** Show the search box. */
		search?: boolean;
		filters?: Filter[];
		sortKey?: string;
		sortDir?: SortDirection;
		onSort?: (key: string, dir: SortDirection) => void;
		selectable?: boolean;
		selected?: string[];
		onSelectionChange?: (keys: string[]) => void;
		bulkActions?: Snippet;
		page?: number;
		pageSize?: number;
		/** Total rows across all pages; enables the range and page links. */
		total?: number;
		/** "No records yet" state, shown only when nothing is filtered. */
		empty?: Snippet;
		toolbarExtra?: Snippet;
		/**
		 * Data is loading outside a navigation (client-side fetch). With no
		 * rows yet this shows skeleton rows; with rows it dims them.
		 * Same-route navigations (search, tabs, sort, paging) are detected
		 * on their own.
		 */
		loading?: boolean;
	} = $props();

	// ── Reload feedback (§3.4 rule 4a) ──────────────────────────────
	// A search, tab, sort or page change is a same-path navigation: the
	// old rows stay until the new data arrives. If that takes > 300 ms the
	// rows dim and the card reports aria-busy; nothing is swapped out, so
	// there is no layout shift.
	const RELOAD_FEEDBACK_MS = 300;
	let busy = $state(false);
	const busyFlag = createDelayedFlag(RELOAD_FEEDBACK_MS, (on) => (busy = on));
	const reloading = $derived(
		navigating.to !== null && navigating.to?.url.pathname === pageState.url.pathname
	);
	$effect(() => {
		busyFlag.set(loading || reloading);
	});
	onDestroy(() => busyFlag.dispose());

	const params = $derived(pageState.url.searchParams);
	const activeView = $derived(params.get(viewParam) ?? '');

	/** Any search, filter or non-All view narrows the list. */
	const filtered = $derived(
		Boolean(params.get(searchParam)?.trim()) ||
			Boolean(activeView) ||
			filters.some((f) => Boolean(params.get(f.param)))
	);

	function viewHref(value: string): string {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local throwaway used only to build an href
		const next = new URLSearchParams(params);
		if (value) next.set(viewParam, value);
		else next.delete(viewParam);
		next.delete('page');
		const qs = next.toString();
		return qs ? `?${qs}` : '?';
	}

	const clearHref = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local throwaway used only to build an href
		const next = new URLSearchParams(params);
		for (const key of [searchParam, viewParam, 'page', ...filters.map((f) => f.param)]) {
			next.delete(key);
		}
		const qs = next.toString();
		return qs ? `?${qs}` : '?';
	});

	const totalPages = $derived(total ? Math.max(1, Math.ceil(total / pageSize)) : 1);
	const rangeStart = $derived(total ? (page - 1) * pageSize + 1 : 0);
	const rangeEnd = $derived(total ? Math.min(total, (page - 1) * pageSize + rows.length) : 0);
	const search_ = $derived(params.toString());

	const firstCol = $derived(columns[0]);
	const secondaryCols = $derived(
		columns.slice(1).filter((c) => (c.mobile ?? 'secondary') === 'secondary')
	);
	const endCols = $derived(columns.slice(1).filter((c) => c.mobile === 'end'));

	const pagerLink =
		'inline-flex h-9 items-center gap-1 rounded-[var(--admin-radius-control)] border border-border bg-card px-3 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

{#snippet cellContent(col: (typeof columns)[number], row: (typeof rows)[number])}
	{#if col.cell}{@render col.cell(row)}{:else}{String(
			(row as Record<string, unknown>)[col.key] ?? ''
		)}{/if}
{/snippet}

<section
	aria-label={caption}
	class="min-w-0 rounded-[var(--admin-radius-card)] border border-border bg-card text-card-foreground shadow-[var(--admin-shadow-card)]"
>
	{#if views && views.length > 0}
		<nav
			aria-label={m.admin_index_views()}
			class="flex gap-1 overflow-x-auto border-b border-border px-2 pt-2 sm:px-3"
		>
			{#each views as view (view.value)}
				{@const current = activeView === view.value}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
				<a
					href={viewHref(view.value)}
					aria-current={current ? 'page' : undefined}
					class={cn(
						'-mb-px inline-flex min-h-10 shrink-0 items-center gap-1.5 border-b-2 px-3 text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
						current
							? 'border-foreground text-foreground'
							: 'border-transparent text-muted-foreground hover:text-foreground'
					)}
				>
					{view.label}
					{#if view.count !== undefined}
						<span
							class={cn(
								'rounded-full px-1.5 text-xs tabular-nums',
								current ? 'bg-foreground/10' : 'bg-muted'
							)}>{view.count}</span
						>
					{/if}
				</a>
			{/each}
		</nav>
	{/if}

	{#if search || filters.length > 0 || toolbarExtra || selected.length > 0}
		<div class="px-3 pt-3 sm:px-4">
			<TableToolbar
				{searchParam}
				{searchPlaceholder}
				{filters}
				selectedCount={selected.length}
				{bulkActions}
				onClearSelection={onSelectionChange ? () => onSelectionChange([]) : undefined}
				extra={toolbarExtra}
				showSearch={search}
				inset
			/>
		</div>
	{/if}

	{#if rows.length === 0 && loading}
		<SkeletonRows class="border-t border-border" columns={Math.min(columns.length, 4)} />
	{:else if rows.length === 0}
		<div class="border-t border-border px-4 py-10 text-center">
			{#if filtered || !empty}
				<p class="text-sm text-muted-foreground">{m.admin_no_results()}</p>
				{#if filtered}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
					<a href={clearHref} class="mt-2 inline-block text-sm font-medium underline underline-offset-4">
						{m.admin_clear_filters()}
					</a>
				{/if}
			{:else}
				{@render empty()}
			{/if}
		</div>
	{:else}
		<div
			class={cn(
				'transition-opacity duration-150 motion-reduce:transition-none',
				busy && 'pointer-events-none opacity-60'
			)}
			aria-busy={busy}
			data-index-busy={busy || undefined}
		>
			<div class="hidden border-t border-border sm:block">
				<DataTable
					bare
					{columns}
					{rows}
					{getKey}
					{rowHref}
					{caption}
					{sortKey}
					{sortDir}
					{onSort}
					{selectable}
					{selected}
					{onSelectionChange}
				/>
			</div>

			<ul class="divide-y divide-border border-t border-border sm:hidden" aria-label={caption}>
				{#each rows as row (getKey(row))}
					<li class="flex items-start gap-3 px-4 py-3">
						<div class="min-w-0 flex-1">
							<div class="min-w-0 text-sm">
								{#if rowHref}
									<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- caller passes a resolved href -->
									<a href={rowHref(row)} class="font-medium hover:underline">
										{@render cellContent(firstCol, row)}
									</a>
								{:else}
									{@render cellContent(firstCol, row)}
								{/if}
							</div>
							{#if secondaryCols.length > 0}
								<div class="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px]">
									{#each secondaryCols as col (col.key)}
										<span class={cn('min-w-0', col.numeric && 'tabular-nums')}>
											{@render cellContent(col, row)}
										</span>
									{/each}
								</div>
							{/if}
						</div>
						{#each endCols as col (col.key)}
							<div class="shrink-0">{@render cellContent(col, row)}</div>
						{/each}
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if total !== undefined && total > 0}
		<footer
			class="flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3 text-sm"
		>
			<p class="text-muted-foreground tabular-nums">
				{m.admin_index_range({ start: String(rangeStart), end: String(rangeEnd), total: String(total) })}
			</p>
			{#if totalPages > 1}
				<nav aria-label={m.pagination_label()} class="flex items-center gap-2">
					{#if page > 1}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
						<a href={pageHref(search_, page - 1)} rel="prev" class={pagerLink}>
							<ChevronLeft class="h-4 w-4" aria-hidden="true" />{m.pagination_prev()}
						</a>
					{/if}
					{#if page < totalPages}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
						<a href={pageHref(search_, page + 1)} rel="next" class={pagerLink}>
							{m.pagination_next()}<ChevronRight class="h-4 w-4" aria-hidden="true" />
						</a>
					{/if}
				</nav>
			{/if}
		</footer>
	{/if}
</section>
