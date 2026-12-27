<script lang="ts">
	/**
	 * One annotated settings section: title and description on the left,
	 * a card of fields on the right (`lg` and up); stacked below `lg`.
	 */
	import { cn } from '$lib/utils';
	import Card from './Card.svelte';
	import type { Snippet } from 'svelte';

	let {
		title,
		description,
		id,
		class: className = '',
		children
	}: {
		title: string;
		description?: string;
		id?: string;
		class?: string;
		children: Snippet;
	} = $props();
</script>

<section
	{id}
	class={cn(
		'grid gap-3 py-6 first:pt-0 last:pb-0 lg:grid-cols-[minmax(0,18rem)_minmax(0,1fr)] lg:gap-8',
		className
	)}
>
	<div class="min-w-0">
		<h2 class="type-heading">{title}</h2>
		{#if description}
			<p class="type-help mt-1 text-muted-foreground">{description}</p>
		{/if}
	</div>
	<Card>
		{@render children()}
	</Card>
</section>
