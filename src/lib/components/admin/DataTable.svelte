<script lang="ts" module>
	/**
	 * The one admin table.
	 *
	 * Wraps the 14 hand-rolled `<table>` blocks across the admin. Getting
	 * these right once is worth more than it looks: the mobile
	 * `overflow-hidden`-instead-of-`overflow-x-auto` bug had to be fixed
	 * in 13 separate files in v3.8.0 precisely because there was no shared
	 * component to fix it in.
	 *
	 * ## Generic over the row type
	 *
	 * `Column<T>` carries the row type through to the `cell` snippet, so a
	 * column that reads `row.titel` is a compile error rather than a blank
	 * cell discovered in the browser.
	 *
	 * ## What is here for Phase 3
	 *
	 * `sortable`/`sortKey`/`sortDir` and the selection props are wired now
	 * but drive no fetching — the parent owns the data. This is
	 * deliberate: designing the surface with search, sort and bulk actions
	 * in mind means Phase 3 extends this component rather than rewriting
	 * every call site a second time.
	 */
	import type { Snippet } from 'svelte';

	export type SortDirection = 'asc' | 'desc';

	export type Column<T> = {
		/** Stable identity, and the value passed to `onSort`. */
		key: string;
		header: string;
		/** Renders the cell. Omit to fall back to `String(row[key])`. */
		cell?: Snippet<[T]>;
		align?: 'left' | 'right' | 'center';
		/** Marks the column sortable. Requires `onSort` to do anything. */
		sortable?: boolean;
		/** Extra classes on both `<th>` and `<td>` — e.g. `hidden sm:table-cell`. */
		class?: string;
		/** Renders numbers with `tabular-nums` so digits align down the column. */
		numeric?: boolean;
		/**
		 * How IndexTable's phone list shows this column: `secondary` puts it
		 * on the second line, `end` at the right of the first line (row
		 * menus), `hidden` drops it. The first column is always the primary
		 * line. Unset means secondary.
		 */
		mobile?: 'secondary' | 'end' | 'hidden';
	};
</script>

<script lang="ts" generics="T">
	import { cn } from '$lib/utils';
	import * as m from '$lib/paraglide/messages';
	import { ArrowDown, ArrowUp, ArrowUpDown } from '@lucide/svelte';

	let {
		columns,
		rows,
		getKey,
		empty,
		caption,
		sortKey,
		sortDir = 'asc',
		onSort,
		selectable = false,
		selected = [],
		onSelectionChange,
		rowHref,
		bare = false,
		scrollLabel,
		leading,
		leadingHeader = '',
		rowLabel,
		class: className = ''
	}: {
		columns: Column<T>[];
		rows: T[];
		/** Stable key per row — required, because index keys corrupt on sort. */
		getKey: (row: T) => string;
		/** Shown instead of the table when there are no rows. */
		empty?: Snippet;
		/** Accessible description of the table for screen readers. */
		caption?: string;
		sortKey?: string;
		sortDir?: SortDirection;
		onSort?: (key: string, dir: SortDirection) => void;
		selectable?: boolean;
		selected?: string[];
		onSelectionChange?: (keys: string[]) => void;
		/** Makes rows navigable; renders the first cell as a link. */
		rowHref?: (row: T) => string;
		/** No border, radius or shadow: the table sits inside a Card (IndexTable). */
		bare?: boolean;
		/**
		 * For tables with no links or controls inside: makes the scroll
		 * container a labelled, focusable region so keyboard users can
		 * scroll it on a phone (axe `scrollable-region-focusable`).
		 */
		scrollLabel?: string;
		/** A narrow cell before the first column (thumbnails). */
		leading?: Snippet<[T]>;
		/** Screen-reader header for the leading column. */
		leadingHeader?: string;
		/** Names a row for its checkbox ("Select #1001"). */
		rowLabel?: (row: T) => string;
		class?: string;
	} = $props();

	const allKeys = $derived(rows.map(getKey));
	const allSelected = $derived(rows.length > 0 && selected.length === rows.length);
	// Drives the header checkbox's indeterminate state — "some but not all".
	const someSelected = $derived(selected.length > 0 && !allSelected);

	function toggleAll() {
		onSelectionChange?.(allSelected ? [] : allKeys);
	}

	function toggleRow(key: string) {
		onSelectionChange?.(
			selected.includes(key) ? selected.filter((k) => k !== key) : [...selected, key]
		);
	}

	function headerSort(col: Column<T>) {
		if (!col.sortable || !onSort) return;
		// Re-clicking the active column flips direction; a new column
		// starts ascending, which is what every table in this class does.
		const nextDir: SortDirection = sortKey === col.key && sortDir === 'asc' ? 'desc' : 'asc';
		onSort(col.key, nextDir);
	}

	/**
	 * Edge fades. On a phone a wide table scrolls sideways inside its card,
	 * and a column cut at the card edge read as clipped, not scrollable
	 * (the discounts table at 375px). A fade on the side that has more
	 * content says "there is more this way" and goes once you reach it.
	 */
	let scroller = $state<HTMLElement | null>(null);
	let fadeStart = $state(false);
	let fadeEnd = $state(false);

	function updateFades() {
		if (!scroller) return;
		const { scrollLeft, scrollWidth, clientWidth } = scroller;
		const max = scrollWidth - clientWidth;
		// scrollLeft is negative in RTL; compare magnitudes.
		const pos = Math.abs(scrollLeft);
		fadeStart = max > 1 && pos > 1;
		fadeEnd = max > 1 && pos < max - 1;
	}

	$effect(() => {
		if (!scroller) return;
		updateFades();
		const observer = new ResizeObserver(updateFades);
		observer.observe(scroller);
		const table = scroller.querySelector('table');
		if (table) observer.observe(table);
		return () => observer.disconnect();
	});

	const alignClass = (col: Column<T>) =>
		col.align === 'right' ? 'text-right' : col.align === 'center' ? 'text-center' : 'text-left';
</script>

{#if rows.length === 0 && empty}
	<div class="rounded-[var(--admin-radius-card)] border border-dashed border-border bg-card p-8 text-center">
		{@render empty()}
	</div>
{:else}
	<!--
		`overflow-x-auto` and NOT `overflow-hidden`: the latter clips wide
		tables on a phone instead of letting them scroll, which is the
		exact defect fixed across 13 files in v3.8.0.
	-->
	<div class="relative">
	<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
	<div
		bind:this={scroller}
		onscroll={updateFades}
		role={scrollLabel ? 'region' : undefined}
		aria-label={scrollLabel}
		tabindex={scrollLabel ? 0 : undefined}
		class={cn(
			'overflow-x-auto bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
			// Inside an IndexTable the row ⋯ menus would be clipped by the
			// scroll container; from lg up the table fits, so let them out.
			bare
				? 'lg:overflow-visible'
				: 'rounded-[var(--admin-radius-card)] border border-border shadow-[var(--admin-shadow-card)]',
			className
		)}
	>
		<table class="type-body w-full">
			{#if caption}
				<caption class="sr-only">{caption}</caption>
			{/if}
			<thead class="bg-muted">
				<tr>
					{#if selectable}
						<th scope="col" class="w-10 px-4 py-2">
							<input
								type="checkbox"
								checked={allSelected}
								indeterminate={someSelected}
								onchange={toggleAll}
								aria-label={m.admin_select_all_rows()}
								class="h-4 w-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
							/>
						</th>
					{/if}
					{#if leading}
						<th scope="col" class="w-14 py-2 pl-4 pr-0"><span class="sr-only">{leadingHeader}</span></th>
					{/if}
					{#each columns as col (col.key)}
						{@const isActive = sortKey === col.key}
						<th
							scope="col"
							class={cn(
								'type-help type-medium px-4 py-2 text-muted-foreground',
								alignClass(col),
								col.class
							)}
							aria-sort={isActive ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}
						>
							{#if col.sortable && onSort}
								<button
									type="button"
									onclick={() => headerSort(col)}
									class={cn(
										'-mx-1 inline-flex items-center gap-1 rounded px-1 py-0.5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
										col.align === 'right' && 'flex-row-reverse',
										!isActive && 'text-foreground/75'
									)}
								>
									{col.header}
									{#if isActive}
										{#if sortDir === 'asc'}
											<ArrowUp class="h-3.5 w-3.5" aria-hidden="true" />
										{:else}
											<ArrowDown class="h-3.5 w-3.5" aria-hidden="true" />
										{/if}
									{:else}
										<ArrowUpDown class="h-3.5 w-3.5 opacity-40" aria-hidden="true" />
									{/if}
								</button>
							{:else}
								{col.header}
							{/if}
						</th>
					{/each}
				</tr>
			</thead>
			<tbody>
				{#each rows as row (getKey(row))}
					{@const key = getKey(row)}
					<tr class="border-t border-border transition-colors hover:bg-muted/50">
						{#if selectable}
							<td class="px-4 py-2.5">
								<input
									type="checkbox"
									checked={selected.includes(key)}
									onchange={() => toggleRow(key)}
									aria-label={m.admin_select_row_named({ label: rowLabel ? rowLabel(row) : key })}
									class="h-4 w-4 rounded border-input accent-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
								/>
							</td>
						{/if}
						{#if leading}
							<td class="w-14 py-2 pl-4 pr-0">{@render leading(row)}</td>
						{/if}
						{#each columns as col, i (col.key)}
							<td
								class={cn(
									'px-4 py-2.5',
									alignClass(col),
									col.numeric && 'tabular-nums',
									col.class
								)}
							>
								{#if i === 0 && rowHref}
									<!--
										Only the first cell links. A whole-row <a> would swallow
										the action buttons that live in the last column.
									-->
									<a
										href={rowHref(row)}
										class="rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
									>
										{#if col.cell}{@render col.cell(row)}{:else}{String(
												(row as Record<string, unknown>)[col.key] ?? ''
											)}{/if}
									</a>
								{:else if col.cell}
									{@render col.cell(row)}
								{:else}
									{String((row as Record<string, unknown>)[col.key] ?? '')}
								{/if}
							</td>
						{/each}
					</tr>
				{/each}
			</tbody>
		</table>
	</div>
	<!-- Decorative: the scroll position is already in the scroll container. -->
	<span
		data-scroll-fade="start"
		aria-hidden="true"
		class={cn(
			'pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-card to-transparent transition-opacity duration-150',
			!bare && 'rounded-l-[var(--admin-radius-card)]',
			fadeStart ? 'opacity-100' : 'opacity-0'
		)}
	></span>
	<span
		data-scroll-fade="end"
		aria-hidden="true"
		class={cn(
			'pointer-events-none absolute inset-y-0 right-0 w-10 bg-gradient-to-l from-card to-transparent transition-opacity duration-150',
			!bare && 'rounded-r-[var(--admin-radius-card)]',
			fadeEnd ? 'opacity-100' : 'opacity-0'
		)}
	></span>
	</div>
{/if}
