<script lang="ts">
	/**
	 * The admin multi-line field: the same border, radius, padding and
	 * text size as `TextInput`. `rows` sets the starting height (3 by
	 * default); it grows with the browser's resize handle, vertically only.
	 */
	import { cn } from '$lib/utils';
	import type { HTMLTextareaAttributes } from 'svelte/elements';

	type Props = {
		value?: string | null;
		class?: string;
	} & Omit<HTMLTextareaAttributes, 'class' | 'value'>;

	let { value = $bindable(''), rows = 3, class: className = '', ...rest }: Props = $props();
</script>

<textarea
	bind:value
	{rows}
	class={cn(
		'type-control block w-full resize-y rounded-[var(--admin-radius-control)] border border-input bg-card px-[var(--admin-control-px)] py-2 text-foreground transition-colors placeholder:text-muted-foreground hover:border-ring/60',
		'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1',
		'disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive',
		className
	)}
	{...rest}
></textarea>
