<script lang="ts">
	/**
	 * Vertical rhythm from the spacing tokens, so pages stop picking
	 * `space-y-3` / `space-y-4` / `space-y-6` by feel.
	 *
	 *   field   6px   label → control → help (FormField uses it)
	 *   tight   8px   rows inside a group
	 *   stack   16px  fields in a form, blocks in a card (default)
	 *   section 16px phone / 20px desktop  cards on a page
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	export type StackGap = 'field' | 'tight' | 'stack' | 'section';

	let {
		gap = 'stack',
		as = 'div',
		class: className = '',
		children,
		...rest
	}: {
		gap?: StackGap;
		as?: 'div' | 'section' | 'ul' | 'ol' | 'fieldset' | 'form';
		class?: string;
		children: Snippet;
		[key: string]: unknown;
	} = $props();

	const GAPS: Record<StackGap, string> = {
		field: 'gap-[var(--admin-space-field)]',
		tight: 'gap-2',
		stack: 'gap-[var(--admin-space-stack)]',
		section: 'gap-[var(--admin-space-section)]'
	};
</script>

<svelte:element this={as} class={cn('flex min-w-0 flex-col', GAPS[gap], className)} {...rest}>
	{@render children()}
</svelte:element>
