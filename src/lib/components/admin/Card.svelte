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
	 * Use `CardSection` for divided sub-sections instead of nesting cards.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		title,
		description,
		action,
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
		<header class={cn('flex items-start justify-between gap-3 px-4 pt-4 sm:px-5', flush && 'pb-3')}>
			<div class="min-w-0">
				<h2
					id={headingId}
					class={cn('text-sm font-semibold', tone === 'critical' && 'text-destructive')}
				>
					{title}
				</h2>
				{#if description}
					<p class="mt-0.5 text-[13px] leading-[18px] text-muted-foreground">{description}</p>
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
			<div class={cn('space-y-4 px-4 pb-4 sm:px-5 sm:pb-5', title ? 'pt-3' : 'pt-4 sm:pt-5')}>
				{@render children()}
			</div>
		{/if}
	{/if}
</section>
