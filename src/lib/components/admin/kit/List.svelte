<script lang="ts">
	/**
	 * A divided list of `ListRow`s that runs to the card edges. Put it in
	 * a `Card flush`.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		label,
		class: className = '',
		children
	}: { label?: string; class?: string; children: Snippet } = $props();
</script>

<ul aria-label={label} class={cn('divide-y divide-border', className)}>
	{@render children()}
</ul>
