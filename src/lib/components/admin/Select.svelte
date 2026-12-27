<script lang="ts">
	/**
	 * A styled native <select>: the same height, border and radius as
	 * `Input`, kept native for mobile ergonomics (the OS picker) and for
	 * forms that post without JavaScript. Replaces the hand-rolled select
	 * classes repeated across 15 route files (AUDIT X14).
	 */
	import { ChevronDown } from '@lucide/svelte';
	import { cn } from '$lib/utils';
	import type { HTMLSelectAttributes } from 'svelte/elements';
	import type { Snippet } from 'svelte';

	type Props = {
		value?: unknown;
		/** `full` (default) fills the column; `short` fits a number or a
		 *  short choice; `medium` fits a name. Same steps as TextInput. */
		width?: 'full' | 'short' | 'medium';
		class?: string;
		children: Snippet;
	} & Omit<HTMLSelectAttributes, 'class' | 'value' | 'children'>;

	let {
		value = $bindable(),
		width = 'full',
		class: className = '',
		children,
		...rest
	}: Props = $props();
	const WIDTHS = { full: 'w-full', short: 'w-full max-w-40', medium: 'w-full max-w-xs' };
</script>

<div class={cn('relative', WIDTHS[width], className)}>
	<select
		bind:value
		class={cn(
			'type-control h-[var(--admin-control-h)] w-full appearance-none rounded-[var(--admin-radius-control)] border border-input bg-card py-1 pl-[var(--admin-control-px)] pr-9 text-foreground transition-colors hover:border-ring/60',
			'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
			'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive'
		)}
		{...rest}
	>
		{@render children()}
	</select>
	<ChevronDown
		class="pointer-events-none absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
		aria-hidden="true"
	/>
</div>
