<script lang="ts">
	/**
	 * One row of a `List`: a title, an optional subdued meta line, and
	 * something at the end (an amount, a badge, a count). With `href` the
	 * whole row is the link, at least 44px tall on phones.
	 *
	 * Title is body text (medium), meta is help text: the same two sizes
	 * on every list in the admin.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		title,
		meta,
		href,
		leading,
		trailing,
		subline,
		titleClass = '',
		wrapMeta = false,
		class: className = ''
	}: {
		title: string;
		meta?: string;
		href?: string;
		leading?: Snippet;
		trailing?: Snippet;
		/**
		 * A line under the meta for a badge or two. Use it instead of
		 * `trailing` when the end of the row would squeeze the title (an
		 * order number must never be cut off).
		 */
		subline?: Snippet;
		/** E.g. `font-mono` for an order number. */
		titleClass?: string;
		/** Let the meta line wrap (descriptions) instead of truncating (emails, paths). */
		wrapMeta?: boolean;
		class?: string;
	} = $props();

	const row =
		'flex min-h-[var(--admin-row-h)] items-center gap-3 px-[var(--admin-space-card)] py-2.5';
</script>

{#snippet body()}
	{#if leading}<div class="shrink-0">{@render leading()}</div>{/if}
	<div class="min-w-0 flex-1">
		<div class={cn('type-label truncate text-foreground', titleClass)}>{title}</div>
		{#if meta}<div class={cn('type-help ink-subdued', !wrapMeta && 'truncate')}>{meta}</div>{/if}
		{#if subline}<div class="mt-1 flex flex-wrap items-center gap-2">{@render subline()}</div>{/if}
	</div>
	{#if trailing}
		<div class="type-body flex shrink-0 items-center gap-2 tabular-nums">{@render trailing()}</div>
	{/if}
{/snippet}

<li class={className}>
	{#if href}
		<a
			{href}
			class={cn(
				row,
				'transition-colors hover:bg-muted/40 focus-visible:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring'
			)}
		>
			{@render body()}
		</a>
	{:else}
		<div class={row}>{@render body()}</div>
	{/if}
</li>
