<script lang="ts">
	/**
	 * The two-column resource page: what the thing IS in the main column
	 * (about 2/3: title, body, media, prices, line items), what STATE it is
	 * in and how it is ORGANISED in the sidebar (status, schedule,
	 * category, tags, customer). Shopify, Ghost, Sanity and Payload all use
	 * this shape; every admin editor was one column (AUDIT X2).
	 *
	 * - `lg` and up: `main` beside an `aside` capped at 22rem, so the
	 *   sidebar stays a sidebar on a 1920px screen.
	 * - Below `lg`: one column, main first. `priority` (e.g. a Status card)
	 *   moves ABOVE main on small screens so state stays visible, and sits
	 *   at the top of the sidebar on large ones. It is rendered once and
	 *   placed with grid lines, never duplicated, so form fields inside it
	 *   post exactly once.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		main,
		aside,
		priority,
		class: className = ''
	}: {
		main: Snippet;
		aside?: Snippet;
		priority?: Snippet;
		class?: string;
	} = $props();
</script>

<div
	class={cn(
		'grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(18rem,22rem)] lg:grid-rows-[auto_1fr] lg:gap-5',
		className
	)}
>
	{#if priority}
		<div class="min-w-0 space-y-4 lg:col-start-2 lg:row-start-1 lg:space-y-5">
			{@render priority()}
		</div>
	{/if}
	<div class="min-w-0 space-y-4 lg:col-start-1 lg:row-span-2 lg:row-start-1 lg:space-y-5">
		{@render main()}
	</div>
	{#if aside}
		<div
			class={cn(
				'min-w-0 space-y-4 self-start lg:col-start-2 lg:space-y-5',
				priority ? 'lg:row-start-2' : 'lg:row-span-2 lg:row-start-1'
			)}
		>
			{@render aside()}
		</div>
	{/if}
</div>
