<script lang="ts">
	/**
	 * A tertiary text action: "View all", "Edit", "Open queue". Body-sized
	 * text, no border, and a 44×44 hit area on phones that does not move
	 * the layout (negative margins absorb the extra height). Goes in a
	 * Card's `action` slot or at the end of a row.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		href,
		onclick,
		external = false,
		class: className = '',
		children
	}: {
		href?: string;
		onclick?: (e: MouseEvent) => void;
		external?: boolean;
		class?: string;
		children: Snippet;
	} = $props();

	const cls = $derived(
		cn(
			'type-body type-medium -my-2.5 -mx-2 inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--admin-radius-control)] px-2 text-foreground underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:-my-1 md:min-h-8 md:min-w-0',
			className
		)
	);
</script>

{#if href}
	<a
		{href}
		class={cls}
		target={external ? '_blank' : undefined}
		rel={external ? 'noopener noreferrer' : undefined}>{@render children()}</a
	>
{:else}
	<button type="button" class={cls} {onclick}>{@render children()}</button>
{/if}
