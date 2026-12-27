<script lang="ts">
	/**
	 * A divided sub-section inside a `Card`: a top hairline and the card's
	 * own padding, instead of a card nested in a card.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		title,
		description,
		class: className = '',
		children
	}: {
		title?: string;
		description?: string;
		class?: string;
		children: Snippet;
	} = $props();
</script>

<div
	class={cn(
		'space-y-[var(--admin-space-stack)] border-t border-border p-[var(--admin-space-card)] first:border-t-0',
		className
	)}
>
	{#if title || description}
		<div>
			{#if title}<h3 class="type-subheading text-foreground">{title}</h3>{/if}
			{#if description}<p class="type-help ink-subdued mt-0.5">{description}</p>{/if}
		</div>
	{/if}
	{@render children()}
</div>
