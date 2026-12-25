<script lang="ts">
	/**
	 * Placeholder rows for a list whose first load is slow (IndexTable
	 * `loading` with no rows yet, dashboard widgets). Not for page
	 * transitions: those keep the old page and show the top progress bar.
	 *
	 * Bar widths vary per row and column so the block reads as data, not
	 * as a grey wall. Row height matches IndexTable's 44px rows (stacked
	 * 56px on phones), so swapping in real rows does not shift layout.
	 */
	import * as m from '$lib/paraglide/messages';
	import { Skeleton } from '$lib/components/ui/skeleton';
	import { cn } from '$lib/utils';

	let {
		rows = 5,
		columns = 4,
		label,
		class: className
	}: {
		rows?: number;
		columns?: number;
		/** Announced to screen readers; defaults to "Loading…". */
		label?: string;
		class?: string;
	} = $props();

	const WIDTHS = ['w-3/4', 'w-1/2', 'w-2/3', 'w-1/3', 'w-5/6', 'w-2/5'];
	const width = (r: number, c: number) => WIDTHS[(r * 7 + c * 3) % WIDTHS.length];
</script>

<div role="status" aria-live="polite" class={cn('divide-y divide-border', className)} data-skeleton-rows>
	<span class="sr-only">{label ?? m.admin_loading()}</span>
	{#each Array.from({ length: rows }, (_, i) => i) as r (r)}
		<div class="flex min-h-14 items-center gap-4 px-4 sm:min-h-11">
			{#each Array.from({ length: columns }, (_, i) => i) as c (c)}
				<div class={cn('flex-1', c > 1 && 'hidden sm:block')}>
					<Skeleton class={cn('h-3', width(r, c))} />
				</div>
			{/each}
		</div>
	{/each}
</div>
