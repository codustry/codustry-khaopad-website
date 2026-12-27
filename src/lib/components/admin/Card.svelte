<script lang="ts">
	/**
	 * The admin card: white on the grey page ground.
	 *
	 * One answer to the three section-heading styles the admin had (bold
	 * "EN", uppercase grey `tracking-wider`, shadcn `CardTitle`). The title
	 * is 14px semibold, sentence case, never uppercase.
	 *
	 * - `title` / `description` / `action`: the card header. `action` takes
	 *   one tertiary button or link ("Edit", "View all").
	 * - `tone="critical"`: the danger zone. Red title and border, white
	 *   body, one destructive outline button inside.
	 * - `flush`: no body padding, for a table or a list of `CardSection`s
	 *   that run to the edges.
	 *
	 * - `footer`: a row under the body, right-aligned, for the card's own
	 *   secondary actions. Never a save button: a form saves once, from
	 *   the page's SaveBar.
	 *
	 * Use `CardSection` for divided sub-sections instead of nesting cards.
	 * Typography and padding come from the admin kit tokens (app.css).
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		title,
		description,
		action,
		footer,
		titleMeta,
		tone = 'default',
		flush = false,
		id,
		class: className = '',
		children
	}: {
		title?: string;
		description?: string;
		/** One tertiary action, right of the title. */
		action?: Snippet;
		/** A row under the body for the card's secondary actions. */
		footer?: Snippet;
		/** A badge after the title (status, count). */
		titleMeta?: Snippet;
		tone?: 'default' | 'critical';
		flush?: boolean;
		/** Id for the card; the heading gets `${id}-title`. */
		id?: string;
		class?: string;
		children?: Snippet;
	} = $props();

	const uid = $props.id();
	const headingId = $derived(`${id ?? uid}-title`);
</script>

<section
	{id}
	aria-labelledby={title ? headingId : undefined}
	class={cn(
		'min-w-0 rounded-[var(--admin-radius-card)] border bg-card text-card-foreground shadow-[var(--admin-shadow-card)]',
		tone === 'critical' ? 'border-destructive/40' : 'border-border',
		className
	)}
>
	{#if title}
		<header
			class={cn(
				'flex items-start justify-between gap-3 px-[var(--admin-space-card)] pt-[var(--admin-space-card)]',
				flush && 'pb-3'
			)}
		>
			<div class="min-w-0">
				<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
					<h2 id={headingId} class={cn('type-heading', tone === 'critical' && 'ink-critical')}>
						{title}
					</h2>
					{#if titleMeta}{@render titleMeta()}{/if}
				</div>
				{#if description}
					<p class="type-help ink-subdued mt-0.5">{description}</p>
				{/if}
			</div>
			{#if action}
				<div class="-my-1 flex shrink-0 items-center gap-1">{@render action()}</div>
			{/if}
		</header>
	{/if}
	{#if children}
		{#if flush}
			{@render children()}
		{:else}
			<div
				class={cn(
					'space-y-[var(--admin-space-stack)] px-[var(--admin-space-card)] pb-[var(--admin-space-card)]',
					title ? 'pt-3' : 'pt-[var(--admin-space-card)]'
				)}
			>
				{@render children()}
			</div>
		{/if}
	{/if}
	{#if footer}
		<footer
			class="flex flex-wrap items-center justify-end gap-2 border-t border-border px-[var(--admin-space-card)] py-3"
		>
			{@render footer()}
		</footer>
	{/if}
</section>
