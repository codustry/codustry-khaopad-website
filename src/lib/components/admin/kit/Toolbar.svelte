<script lang="ts">
	/**
	 * A row of controls above a list or a grid that is not an IndexTable
	 * (media, folders): a search or filter on the left, actions on the
	 * right. On a phone the two groups stack, start first, each full width.
	 * Lists with URL search and filters use `TableToolbar` instead.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		label,
		start,
		end,
		class: className = ''
	}: {
		/** Accessible name of the toolbar. */
		label: string;
		start?: Snippet;
		end?: Snippet;
		class?: string;
	} = $props();
</script>

<div
	role="toolbar"
	aria-label={label}
	class={cn('flex flex-col gap-2 md:flex-row md:items-center md:justify-between', className)}
>
	{#if start}<div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">{@render start()}</div>{/if}
	{#if end}<div class="flex flex-wrap items-center gap-2 md:justify-end">{@render end()}</div>{/if}
</div>
