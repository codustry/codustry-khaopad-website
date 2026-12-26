<script lang="ts" module>
	/** One built-in view: a tab that sets `param` to `value` ("" = All). */
	export type IndexView = { label: string; value: string; count?: number };
	/** A user's saved view: a named query string (see /api/admin/saved-views). */
	export type SavedIndexView = { id: string; name: string; query: string };
</script>

<script lang="ts" generics="T">
	/**
	 * The admin index page: one card holding view tabs, the search /
	 * filter toolbar, the table and the pagination footer (SPEC §3.5,
	 * benchmark §3.2 "IndexTable v2").
	 *
	 * Composes `TableToolbar` and `DataTable` rather than replacing them,
	 * so screens that still use those directly keep working.
	 *
	 * - **Tabs** are links that set one query parameter (default
	 *   `status`), with counts. A view is linkable and survives reload.
	 * - **Saved views** (`savedViewResource`): the user's own tabs after
	 *   the built-in ones, each a stored query string. "Save view" appears
	 *   once the current search / filters differ from every tab; the
	 *   active saved tab carries a delete button (with Undo).
	 * - **Filters** render as chips with popovers (phones: one Filters
	 *   sheet). **Sort** uses the column headers on desktop and a Sort
	 *   popover on phones; without an `onSort` handler the table writes
	 *   `?sort=&dir=` itself.
	 * - **Pagination** shows "1–50 of 214" with previous / next links that
	 *   keep every other query parameter.
	 * - **Empty states** render inside the card. `empty` is for "no records
	 *   yet"; when a search, filter or non-All tab is active the card shows
	 *   "no results" with a clear-filters link instead, because "you have
	 *   no articles" on a filtered view reads like data loss.
	 * - **Phones** get a stacked list instead of a sideways-scrolling table:
	 *   the first column, then the `secondary` columns on a second line,
	 *   with `end` columns (the row menu) on the right — or the page's own
	 *   `mobileRow` card. Bulk selection on phones starts from "Select".
	 * - **Thumbnails**: `thumbnail` renders a leading image cell.
	 */
	import { goto, invalidateAll } from '$app/navigation';
	import { navigating, page as pageState } from '$app/state';
	import { onDestroy } from 'svelte';
	import { createDelayedFlag } from './delayed-flag';
	import SkeletonRows from './SkeletonRows.svelte';
	import { toast } from './toast.svelte';
	import * as Popover from '$lib/components/ui/popover';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { pageHref } from '$lib/pagination';
	import { normaliseViewQuery } from '$lib/view-query';
	import { cn } from '$lib/utils';
	import { ArrowUpDown, ChevronLeft, ChevronRight, Plus, X } from '@lucide/svelte';
	import type { Snippet } from 'svelte';
	import DataTable, { type Column, type SortDirection } from './DataTable.svelte';
	import TableToolbar, { type Filter } from './TableToolbar.svelte';

	let {
		columns,
		rows,
		getKey,
		rowHref,
		rowLabel,
		caption,
		views,
		viewParam = 'status',
		savedViews = [],
		savedViewResource,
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
		thumbnail,
		mobileRow,
		loading = false
	}: {
		columns: Column<T>[];
		rows: T[];
		getKey: (row: T) => string;
		rowHref?: (row: T) => string;
		/** Names a row for its selection checkbox ("Select #1001"). */
		rowLabel?: (row: T) => string;
		caption?: string;
		views?: IndexView[];
		viewParam?: string;
		/** The user's saved views for this index (from the page load). */
		savedViews?: SavedIndexView[];
		/** Enables saving views; the resource name they are stored under. */
		savedViewResource?: string;
		searchParam?: string;
		searchPlaceholder?: string;
		/** Show the search box. */
		search?: boolean;
		filters?: Filter[];
		sortKey?: string;
		sortDir?: SortDirection;
		/** Omit to let the table write `?sort=&dir=` itself. */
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
		/** Leading image cell (use `Thumbnail`). */
		thumbnail?: Snippet<[T]>;
		/**
		 * The phone card for one row. Rendered inside the row link, so it
		 * must not contain links or buttons of its own.
		 */
		mobileRow?: Snippet<[T]>;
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

	// ── Saved views ─────────────────────────────────────────────────
	const currentQuery = $derived(normaliseViewQuery(params));
	const activeSaved = $derived(savedViews.find((v) => v.query === currentQuery) ?? null);
	/** Current query matches a built-in tab exactly (nothing else set). */
	const matchesBuiltIn = $derived(
		(views ?? []).some(
			(v) =>
				normaliseViewQuery(v.value ? `${viewParam}=${encodeURIComponent(v.value)}` : '') ===
				currentQuery
		)
	);
	const canSaveView = $derived(
		Boolean(savedViewResource) && currentQuery !== '' && !activeSaved && !matchesBuiltIn
	);

	let saveOpen = $state(false);
	let saveName = $state('');
	let saving = $state(false);

	async function postView(name: string, query: string): Promise<void> {
		const res = await fetch('/api/admin/saved-views', {
			method: 'POST',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ resource: savedViewResource, name, query })
		});
		if (!res.ok) throw new Error(`Save failed: ${res.status}`);
		await invalidateAll();
	}

	async function saveView(event: SubmitEvent) {
		event.preventDefault();
		const name = saveName.trim();
		if (!name || saving) return;
		saving = true;
		try {
			await postView(name, currentQuery);
			toast.success(m.admin_view_saved());
			saveOpen = false;
			saveName = '';
		} catch {
			toast.error(m.admin_toast_error());
		} finally {
			saving = false;
		}
	}

	async function deleteView(view: SavedIndexView) {
		const res = await fetch(`/api/admin/saved-views?id=${encodeURIComponent(view.id)}`, {
			method: 'DELETE'
		});
		if (!res.ok) {
			toast.error(m.admin_toast_error());
			return;
		}
		await invalidateAll();
		toast.undoable(m.admin_view_deleted(), () => postView(view.name, view.query));
	}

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

	// ── Sort ────────────────────────────────────────────────────────
	const sortable = $derived(columns.filter((c) => c.sortable));

	function urlSort(key: string | null, dir: SortDirection) {
		const url = new URL(pageState.url);
		if (key) {
			url.searchParams.set('sort', key);
			url.searchParams.set('dir', dir);
		} else {
			url.searchParams.delete('sort');
			url.searchParams.delete('dir');
		}
		url.searchParams.delete('page');
		// Current route + new query params: no route ID to resolve().
		goto(url, { noScroll: true, keepFocus: true });
	}

	const handleSort = $derived(onSort ?? ((key: string, dir: SortDirection) => urlSort(key, dir)));
	let sortOpen = $state(false);

	// ── Selection on phones ─────────────────────────────────────────
	let selectMode = $state(false);
	const showRowChecks = $derived(selectable && (selectMode || selected.length > 0));

	function toggleRow(key: string) {
		onSelectionChange?.(
			selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]
		);
	}

	function clearSelection() {
		selectMode = false;
		onSelectionChange?.([]);
	}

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
		'type-body inline-flex h-11 items-center gap-1 rounded-[var(--admin-radius-control)] border border-border bg-card px-3 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9';
	const tabClass = (current: boolean) =>
		cn(
			'type-body type-medium -mb-px inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap border-b-2 px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-10',
			current
				? 'border-foreground text-foreground'
				: 'border-transparent text-muted-foreground hover:text-foreground'
		);
	const dirOptions: Array<[SortDirection, () => string]> = [
		['asc', m.admin_sort_asc],
		['desc', m.admin_sort_desc]
	];
</script>

{#snippet cellContent(col: (typeof columns)[number], row: (typeof rows)[number])}
	{#if col.cell}{@render col.cell(row)}{:else}{String(
			(row as Record<string, unknown>)[col.key] ?? ''
		)}{/if}
{/snippet}

{#snippet toolbarEnd()}
	{#if sortable.length > 0}
		<!-- Phones have no column headers: sort lives in a popover. -->
		<div class="sm:hidden">
			<Popover.Root bind:open={sortOpen}>
				<Popover.Trigger
					class="inline-flex h-11 w-11 items-center justify-center rounded-md border border-input bg-background focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-label={m.admin_sort()}
				>
					<ArrowUpDown class="h-4 w-4" aria-hidden="true" />
				</Popover.Trigger>
				<Popover.Content align="end" class="w-60">
					<fieldset class="space-y-1">
						<legend class="type-help type-medium mb-1 text-muted-foreground">{m.admin_sort_by()}</legend>
						<label class="flex min-h-11 items-center gap-2 md:min-h-10">
							<input
								type="radio"
								name="index-sort"
								checked={!sortKey}
								onchange={() => {
									urlSort(null, 'asc');
									sortOpen = false;
								}}
								class="h-4 w-4 accent-primary"
							/>
							{m.admin_sort_default()}
						</label>
						{#each sortable as col (col.key)}
							<label class="flex min-h-11 items-center gap-2 md:min-h-10">
								<input
									type="radio"
									name="index-sort"
									checked={sortKey === col.key}
									onchange={() => {
										handleSort(col.key, sortDir);
										sortOpen = false;
									}}
									class="h-4 w-4 accent-primary"
								/>
								{col.header}
							</label>
						{/each}
					</fieldset>
					{#if sortKey}
						{@const activeKey = sortKey}
						<fieldset class="mt-3 space-y-1 border-t border-border pt-3">
							<legend class="sr-only">{m.admin_sort()}</legend>
							{#each dirOptions as [dir, label] (dir)}
								<label class="flex min-h-11 items-center gap-2 md:min-h-10">
									<input
										type="radio"
										name="index-sort-dir"
										checked={sortDir === dir}
										onchange={() => {
											handleSort(activeKey, dir);
											sortOpen = false;
										}}
										class="h-4 w-4 accent-primary"
									/>
									{label()}
								</label>
							{/each}
						</fieldset>
					{/if}
				</Popover.Content>
			</Popover.Root>
		</div>
	{/if}
	{#if selectable && rows.length > 0}
		<button
			type="button"
			onclick={() => (selectMode = !selectMode)}
			aria-pressed={selectMode}
			class="type-body type-medium inline-flex h-11 items-center rounded-md px-2 text-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
		>
			{selectMode ? m.admin_done() : m.admin_select()}
		</button>
	{/if}
{/snippet}

<section
	aria-label={caption}
	class="min-w-0 rounded-[var(--admin-radius-card)] border border-border bg-card text-card-foreground shadow-[var(--admin-shadow-card)]"
>
	{#if (views && views.length > 0) || savedViews.length > 0 || canSaveView}
		<div class="flex items-end gap-1 border-b border-border px-2 pt-2 sm:px-3">
			<nav aria-label={m.admin_index_views()} class="flex min-w-0 flex-1 gap-1 overflow-x-auto">
				{#each views ?? [] as view (view.value)}
					{@const current = !activeSaved && activeView === view.value}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
					<a
						href={viewHref(view.value)}
						aria-current={current ? 'page' : undefined}
						class={tabClass(current)}
					>
						{view.label}
						{#if view.count !== undefined}
							<span
								class={cn(
									'type-caption rounded-full px-1.5 tabular-nums',
									current ? 'bg-foreground/10' : 'bg-muted'
								)}>{view.count}</span
							>
						{/if}
					</a>
				{/each}
				{#each savedViews as view (view.id)}
					{@const current = activeSaved?.id === view.id}
					<span class="inline-flex shrink-0 items-center">
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
						<a href="?{view.query}" aria-current={current ? 'page' : undefined} class={tabClass(current)}>
							{view.name}
						</a>
						{#if current}
							<button
								type="button"
								onclick={() => deleteView(view)}
								aria-label={m.admin_view_delete({ name: view.name })}
								class="-ml-1 mb-0.5 inline-flex h-8 w-8 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							>
								<X class="h-3.5 w-3.5" aria-hidden="true" />
							</button>
						{/if}
					</span>
				{/each}
			</nav>
			{#if canSaveView}
				<Popover.Root bind:open={saveOpen}>
					<Popover.Trigger
						class="type-body type-medium mb-1 inline-flex h-11 shrink-0 items-center gap-1 rounded-md px-2 text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
					>
						<Plus class="h-3.5 w-3.5" aria-hidden="true" />
						<span>{m.admin_view_save()}</span>
					</Popover.Trigger>
					<Popover.Content align="end" class="w-72">
						<form onsubmit={saveView} class="space-y-3">
							<label class="block space-y-1">
								<span class="type-body type-medium">{m.admin_view_name()}</span>
								<input
									bind:value={saveName}
									maxlength={40}
									required
									class="type-control h-11 w-full rounded-md border border-input bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9"
								/>
							</label>
							<p class="type-help text-muted-foreground">{m.admin_view_save_help()}</p>
							<div class="flex justify-end">
								<Button type="submit" size="sm" disabled={saving || !saveName.trim()}>
									{m.admin_save()}
								</Button>
							</div>
						</form>
					</Popover.Content>
				</Popover.Root>
			{/if}
		</div>
	{/if}

	{#if search || filters.length > 0 || toolbarExtra || selected.length > 0 || sortable.length > 0 || selectable}
		<div class="px-3 pt-3 sm:px-4">
			<TableToolbar
				{searchParam}
				{searchPlaceholder}
				{filters}
				selectedCount={selected.length}
				{bulkActions}
				onClearSelection={onSelectionChange ? clearSelection : undefined}
				extra={toolbarExtra}
				end={toolbarEnd}
				showSearch={search}
				chips
				inset
			/>
		</div>
	{/if}

	{#if rows.length === 0 && loading}
		<SkeletonRows class="border-t border-border" columns={Math.min(columns.length, 4)} />
	{:else if rows.length === 0}
		<div class="border-t border-border px-4 py-10 text-center">
			{#if filtered || !empty}
				<p class="type-body text-muted-foreground">{m.admin_no_results()}</p>
				{#if filtered}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
					<a href={clearHref} class="type-body type-medium mt-2 inline-flex min-h-11 items-center px-2 underline underline-offset-4 md:min-h-0">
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
					{rowLabel}
					{caption}
					{sortKey}
					{sortDir}
					onSort={sortable.length > 0 ? handleSort : undefined}
					{selectable}
					{selected}
					{onSelectionChange}
					leading={thumbnail}
				/>
			</div>

			<ul class="divide-y divide-border border-t border-border sm:hidden" aria-label={caption}>
				{#each rows as row (getKey(row))}
					{@const key = getKey(row)}
					<li class="relative flex items-start gap-3 px-4 py-3">
						{#if showRowChecks}
							<input
								type="checkbox"
								checked={selected.includes(key)}
								onchange={() => toggleRow(key)}
								aria-label={m.admin_select_row_named({ label: rowLabel ? rowLabel(row) : key })}
								class="relative z-10 mt-0.5 h-5 w-5 shrink-0 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
							/>
						{/if}
						{#if thumbnail}
							<div class="shrink-0">{@render thumbnail(row)}</div>
						{/if}
						{#if mobileRow}
							{#if rowHref}
								<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- caller passes a resolved href -->
								<a
									href={rowHref(row)}
									class="-m-1 block min-w-0 flex-1 rounded p-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									{@render mobileRow(row)}
								</a>
							{:else}
								<div class="min-w-0 flex-1">{@render mobileRow(row)}</div>
							{/if}
						{:else}
							<div class="min-w-0 flex-1">
								<div class="type-body min-w-0">
									{#if rowHref}
										<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- caller passes a resolved href -->
										<!--
											The link is at least 44px tall, and its ::after covers
											the whole row, so the row is the tap target. End
											columns (row menus) sit above it with z-10.
										-->
										<a
											href={rowHref(row)}
											class="-my-1 flex min-h-11 flex-col justify-center font-medium after:absolute after:inset-0 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										>
											{@render cellContent(firstCol, row)}
										</a>
									{:else}
										{@render cellContent(firstCol, row)}
									{/if}
								</div>
								{#if secondaryCols.length > 0}
									<div
										class="type-help mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 [&_a]:relative [&_a]:z-10 [&_button]:relative [&_button]:z-10"
									>
										{#each secondaryCols as col (col.key)}
											<span class={cn('min-w-0', col.numeric && 'tabular-nums')}>
												{@render cellContent(col, row)}
											</span>
										{/each}
									</div>
								{/if}
							</div>
							{#each endCols as col (col.key)}
								<div class="relative z-10 shrink-0">{@render cellContent(col, row)}</div>
							{/each}
						{/if}
					</li>
				{/each}
			</ul>
		</div>
	{/if}

	{#if total !== undefined && total > 0}
		<footer
			class="type-body flex flex-wrap items-center justify-between gap-3 border-t border-border px-4 py-3"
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
