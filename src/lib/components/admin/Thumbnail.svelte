<script lang="ts">
	/**
	 * Square image for list rows, line items and pickers (Polaris
	 * Thumbnail). 40px (`sm`) or 56px (`md`); a neutral placeholder icon
	 * when there is no image, so rows keep one height and alignment.
	 *
	 * Decorative by default (`alt=""`): in a row the title next to it
	 * already names the thing. Pass `alt` when the image stands alone.
	 */
	import { ImageIcon } from '@lucide/svelte';
	import { cn } from '$lib/utils';

	let {
		src,
		alt = '',
		size = 'sm',
		class: className = ''
	}: {
		src?: string | null;
		alt?: string;
		size?: 'sm' | 'md';
		class?: string;
	} = $props();

	let failed = $state(false);
	const px = $derived(size === 'md' ? 56 : 40);
</script>

<span
	class={cn(
		'inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[var(--admin-radius-control)] border border-border bg-muted text-muted-foreground',
		size === 'md' ? 'h-14 w-14' : 'h-10 w-10',
		className
	)}
>
	{#if src && !failed}
		<img
			{src}
			{alt}
			width={px}
			height={px}
			loading="lazy"
			decoding="async"
			class="h-full w-full object-cover"
			onerror={() => (failed = true)}
		/>
	{:else}
		<ImageIcon class={size === 'md' ? 'h-5 w-5' : 'h-4 w-4'} aria-hidden="true" />
	{/if}
</span>
