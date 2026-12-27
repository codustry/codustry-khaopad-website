<script lang="ts">
	/**
	 * A checkbox or switch as a full label row.
	 *
	 * A bare 16px checkbox next to 14px text is a 16–20px target on a
	 * phone. Here the whole label row is the target: at least 44px tall
	 * below md (36px from md up) and as wide as its container.
	 *
	 * Native `<input type="checkbox">` underneath, so forms submit and
	 * reset exactly as before (`name`, `value`, `checked`). `switch` draws
	 * it as an on/off switch (`role="switch"`) for settings that turn a
	 * feature on or off; leave it off for picking items from a list.
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';
	import type { HTMLInputAttributes } from 'svelte/elements';

	let {
		label,
		description,
		switch: asSwitch = false,
		checked = $bindable(false),
		class: className = '',
		...rest
	}: {
		label: string | Snippet;
		/** Help text under the row, linked with aria-describedby. */
		description?: string;
		switch?: boolean;
		checked?: boolean;
		class?: string;
	} & Omit<HTMLInputAttributes, 'type' | 'class' | 'checked' | 'role'> = $props();

	const uid = $props.id();
	const descId = `${uid}-desc`;
</script>

{#snippet text()}
	<span class="type-label min-w-0 flex-1 py-2.5 md:py-1.5">
		{#if typeof label === 'string'}{label}{:else}{@render label()}{/if}
	</span>
{/snippet}

<div class={cn('space-y-0.5', className)}>
	<label
		class="-mx-2 flex min-h-[var(--admin-row-h)] cursor-pointer items-center gap-3 rounded-[var(--admin-radius-control)] px-2 text-foreground hover:bg-muted/60 has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60"
	>
		{#if asSwitch}
			{@render text()}
			<input
				type="checkbox"
				role="switch"
				bind:checked
				aria-describedby={description ? descId : undefined}
				class="admin-switch"
				{...rest}
			/>
		{:else}
			<input
				type="checkbox"
				bind:checked
				aria-describedby={description ? descId : undefined}
				class="h-5 w-5 shrink-0 accent-primary md:h-4 md:w-4"
				{...rest}
			/>
			{@render text()}
		{/if}
	</label>
	{#if description}
		<p id={descId} class={cn('type-help ink-subdued', !asSwitch && 'pl-8 md:pl-7')}>
			{description}
		</p>
	{/if}
</div>
