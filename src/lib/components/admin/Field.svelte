<script lang="ts">
	/**
	 * Label, control, help text and error for one form field.
	 *
	 * The control comes in as a snippet that receives the ids it must use,
	 * so the label, help and error are wired with `for` /
	 * `aria-describedby` / `aria-invalid` without each page doing it:
	 *
	 *   <Field label={m.cms_slug()} help={m.cms_slug_help()} error={errors.slug}>
	 *     {#snippet control(a)}<Input id={a.id} aria-describedby={a.describedBy} name="slug" />{/snippet}
	 *   </Field>
	 *
	 * Required fields get an asterisk (hidden from screen readers, which
	 * hear `aria-required` from the control instead).
	 */
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	export type FieldControlAttrs = {
		id: string;
		describedBy: string | undefined;
		invalid: boolean;
		required: boolean;
	};

	let {
		label,
		help,
		error,
		required = false,
		id,
		labelHidden = false,
		class: className = '',
		control
	}: {
		label: string;
		help?: string;
		error?: string | null;
		required?: boolean;
		/** Control id; generated when omitted. */
		id?: string;
		/** Keep the label for screen readers only. */
		labelHidden?: boolean;
		class?: string;
		control: Snippet<[FieldControlAttrs]>;
	} = $props();

	const uid = $props.id();
	const controlId = $derived(id ?? `${uid}-control`);
	const helpId = $derived(`${controlId}-help`);
	const errorId = $derived(`${controlId}-error`);
	const describedBy = $derived(
		[error ? errorId : null, help ? helpId : null].filter(Boolean).join(' ') || undefined
	);
</script>

<div class={cn('space-y-1.5', className)}>
	<label for={controlId} class={cn('block text-sm font-medium', labelHidden && 'sr-only')}>
		{label}
		{#if required}<span class="text-destructive" aria-hidden="true">*</span>{/if}
	</label>
	{@render control({ id: controlId, describedBy, invalid: Boolean(error), required })}
	{#if error}
		<p id={errorId} class="text-[13px] leading-[18px] text-destructive">{error}</p>
	{/if}
	{#if help}
		<p id={helpId} class="text-[13px] leading-[18px] text-muted-foreground">{help}</p>
	{/if}
</div>
