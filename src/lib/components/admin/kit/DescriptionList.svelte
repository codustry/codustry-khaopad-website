<script lang="ts" module>
	import type { Snippet } from 'svelte';

	export type DescriptionItem = {
		term: string;
		/** Plain text value; `—` when empty. Use `detail` for markup. */
		value?: string | number | null;
		detail?: Snippet;
	};
</script>

<script lang="ts">
	/**
	 * Label/value pairs on a detail page (order, customer, payment).
	 *
	 * `layout="stacked"` (default) puts the term above the value, which is
	 * what a 375px screen has room for. `layout="columns"` puts them side
	 * by side from md up (term column 10rem) and stacks on phones.
	 * Terms are help-sized and subdued; values are body text.
	 */
	import { cn } from '$lib/utils';

	let {
		items,
		layout = 'stacked',
		class: className = ''
	}: {
		items: DescriptionItem[];
		layout?: 'stacked' | 'columns';
		class?: string;
	} = $props();
</script>

<dl class={cn('flex flex-col gap-3', className)}>
	{#each items as item, i (item.term + i)}
		<div class={cn('min-w-0', layout === 'columns' && 'md:grid md:grid-cols-[10rem_1fr] md:gap-4')}>
			<dt class="type-help ink-subdued">{item.term}</dt>
			<dd class="type-body min-w-0 break-words text-foreground">
				{#if item.detail}
					{@render item.detail()}
				{:else if item.value === null || item.value === undefined || item.value === ''}
					<span class="ink-subdued">—</span>
				{:else}
					{item.value}
				{/if}
			</dd>
		</div>
	{/each}
</dl>
