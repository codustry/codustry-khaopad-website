<script lang="ts">
	/**
	 * A divided sub-section inside a `Card`: a top hairline and the card's
	 * own padding, instead of a card nested in a card.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		title,
		class: className = '',
		children
	}: {
		title?: string;
		class?: string;
		children: Snippet;
	} = $props();
</script>

<div class={cn('space-y-3 border-t border-border px-4 py-4 first:border-t-0 sm:px-5', className)}>
	{#if title}
		<h3 class="text-[13px] font-semibold text-foreground">{title}</h3>
	{/if}
	{@render children()}
</div>
