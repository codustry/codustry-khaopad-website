<script lang="ts">
	/**
	 * The admin text field.
	 *
	 * 44px tall on phones (the tap target; a text field cannot borrow a
	 * hit area from its wrapper the way a button can) and 36px from md
	 * up, with 16px text on phones so iOS Safari does not zoom on focus.
	 * It reads lighter than the shared `ui/input` it replaces in the
	 * admin: no shadow, a hairline border, 12px side padding.
	 *
	 * - `width`: `full` (default) fills the column; `short` (10rem) is for
	 *   numbers, money, hours and days, so every number field on a screen
	 *   lines up at the same width; `medium` (20rem) is for names and IDs.
	 * - `prefix` / `suffix`: a unit inside the field ("฿", "hours"). The
	 *   unit is decorative (aria-hidden); say it in the label too.
	 *
	 * Use inside `FormField`, which supplies the id and describedby.
	 */
	import { cn } from '$lib/utils';
	import type { HTMLInputAttributes } from 'svelte/elements';

	export type FieldWidth = 'full' | 'short' | 'medium';

	type Props = {
		value?: string | number | null;
		width?: FieldWidth;
		prefix?: string;
		suffix?: string;
		class?: string;
	} & Omit<HTMLInputAttributes, 'class' | 'value' | 'prefix'>;

	let {
		value = $bindable(''),
		width = 'full',
		prefix,
		suffix,
		class: className = '',
		...rest
	}: Props = $props();

	const WIDTHS: Record<FieldWidth, string> = {
		full: 'w-full',
		short: 'w-full max-w-40',
		medium: 'w-full max-w-xs'
	};
	const FRAME =
		'type-control h-[var(--admin-control-h)] rounded-[var(--admin-radius-control)] border border-input bg-card text-foreground transition-colors hover:border-ring/60';
	const FOCUS =
		'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';
</script>

{#if prefix || suffix}
	<label
		class={cn(
			FRAME,
			'flex items-center gap-2 px-[var(--admin-control-px)] focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-1 has-[:disabled]:opacity-50 has-[[aria-invalid=true]]:border-destructive',
			WIDTHS[width],
			className
		)}
	>
		{#if prefix}<span class="ink-subdued shrink-0" aria-hidden="true">{prefix}</span>{/if}
		<input
			bind:value
			class="h-full min-w-0 flex-1 bg-transparent outline-none placeholder:text-muted-foreground disabled:cursor-not-allowed"
			{...rest}
		/>
		{#if suffix}<span class="ink-subdued shrink-0" aria-hidden="true">{suffix}</span>{/if}
	</label>
{:else}
	<input
		bind:value
		class={cn(
			FRAME,
			FOCUS,
			'block px-[var(--admin-control-px)] placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 aria-[invalid=true]:border-destructive',
			WIDTHS[width],
			className
		)}
		{...rest}
	/>
{/if}
