<script lang="ts">
	/**
	 * A horizontal row that wraps: buttons, badges, a label and its value.
	 * `justify="between"` pushes the last child to the end.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		gap = 'normal',
		align = 'center',
		justify = 'start',
		wrap = true,
		class: className = '',
		children
	}: {
		gap?: 'tight' | 'normal' | 'loose';
		align?: 'start' | 'center' | 'baseline' | 'end';
		justify?: 'start' | 'between' | 'end';
		wrap?: boolean;
		class?: string;
		children: Snippet;
	} = $props();

	const GAPS = { tight: 'gap-1.5', normal: 'gap-2', loose: 'gap-4' };
	const ALIGN = {
		start: 'items-start',
		center: 'items-center',
		baseline: 'items-baseline',
		end: 'items-end'
	};
	const JUSTIFY = { start: 'justify-start', between: 'justify-between', end: 'justify-end' };
</script>

<div
	class={cn(
		'flex min-w-0',
		wrap && 'flex-wrap',
		GAPS[gap],
		ALIGN[align],
		JUSTIFY[justify],
		className
	)}
>
	{@render children()}
</div>
