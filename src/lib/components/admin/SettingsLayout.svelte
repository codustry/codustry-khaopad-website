<script lang="ts">
	/**
	 * A stack of annotated settings sections (the Polaris settings
	 * template). Each child is a `SettingsSection`; this only spaces them
	 * and draws the hairline between them.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let { class: className = '', children }: { class?: string; children: Snippet } = $props();
</script>

<div class={cn('divide-y divide-border', className)}>
	{@render children()}
</div>
