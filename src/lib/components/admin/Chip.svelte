<script lang="ts">
	/**
	 * A neutral outline label for operator-created things: tags, collection
	 * names, field flags. Badges are for system status only; a chip has no
	 * tone, so a tag called "Sale" never reads as a state.
	 *
	 * With `onRemove` it gets a remove button (for chip inputs and filter
	 * chips); the button's accessible name includes the chip's label.
	 */
	import { X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		label,
		href,
		onRemove,
		class: className = '',
		children
	}: {
		label: string;
		href?: string;
		onRemove?: () => void;
		class?: string;
		children?: Snippet;
	} = $props();

	const base =
		'inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-card px-2.5 py-0.5 text-xs font-medium text-foreground';
</script>

{#if href}
	<a
		{href}
		class={cn(
			base,
			'hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
			className
		)}
	>
		<span class="truncate">{label}</span>
		{#if children}{@render children()}{/if}
	</a>
{:else}
	<span class={cn(base, onRemove && 'pr-1', className)}>
		<span class="truncate">{label}</span>
		{#if children}{@render children()}{/if}
		{#if onRemove}
			<button
				type="button"
				onclick={onRemove}
				class="-my-3 -mr-2 grid h-11 w-11 shrink-0 place-items-center rounded-full text-muted-foreground md:my-0 md:mr-0 md:h-5 md:w-5 hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				aria-label={m.admin_chip_remove({ label })}
			>
				<X class="h-3 w-3" aria-hidden="true" />
			</button>
		{/if}
	</span>
{/if}
