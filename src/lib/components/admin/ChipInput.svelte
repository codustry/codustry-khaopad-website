<script lang="ts">
	/**
	 * Free-text tags as chips (Polaris tag input): type and press Enter or
	 * comma to add, Backspace in an empty box removes the last chip, each
	 * chip has its own remove button. Posts one hidden `name` field per
	 * value, so the server reads `formData.getAll(name)`.
	 *
	 * `suggestions` feed a native datalist (existing tags elsewhere in the
	 * catalogue) without a custom popup.
	 */
	import { X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';

	let {
		name,
		values = $bindable([]),
		label,
		placeholder,
		suggestions = [],
		max = 50,
		maxLength = 60,
		class: className = ''
	}: {
		name: string;
		values?: string[];
		/** Accessible name of the text box. */
		label: string;
		placeholder?: string;
		suggestions?: string[];
		max?: number;
		maxLength?: number;
		class?: string;
	} = $props();

	const uid = $props.id();
	let draft = $state('');

	function add(raw: string) {
		const next = [...values];
		for (const part of raw.split(',')) {
			const tag = part.trim().slice(0, maxLength);
			if (!tag || next.length >= max) continue;
			if (next.some((t) => t.toLocaleLowerCase() === tag.toLocaleLowerCase())) continue;
			next.push(tag);
		}
		values = next;
		draft = '';
	}

	function remove(index: number) {
		values = values.filter((_, i) => i !== index);
	}

	function onKeydown(event: KeyboardEvent) {
		if (event.key === 'Enter' || event.key === ',') {
			if (!draft.trim()) {
				// Enter on an empty box must not submit the whole form.
				if (event.key === 'Enter') event.preventDefault();
				return;
			}
			event.preventDefault();
			add(draft);
		} else if (event.key === 'Backspace' && draft === '' && values.length > 0) {
			remove(values.length - 1);
		}
	}
</script>

<div class={cn('space-y-2', className)}>
	<input
		type="text"
		bind:value={draft}
		onkeydown={onKeydown}
		onblur={() => draft.trim() && add(draft)}
		aria-label={label}
		aria-describedby={`${uid}-hint`}
		{placeholder}
		list={suggestions.length ? `${uid}-list` : undefined}
		maxlength={maxLength}
		class="h-11 w-full rounded-md border border-input bg-card px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 sm:text-sm"
	/>
	<p id={`${uid}-hint`} class="sr-only">{m.admin_chip_input_hint()}</p>
	{#if suggestions.length}
		<datalist id={`${uid}-list`}>
			{#each suggestions as s (s)}<option value={s}></option>{/each}
		</datalist>
	{/if}
	{#if values.length}
		<ul class="flex flex-wrap gap-1.5" aria-label={label}>
			{#each values as tag, i (tag)}
				<li
					class="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted py-0.5 pl-2.5 pr-1 text-sm"
				>
					<span class="truncate">{tag}</span>
					<button
						type="button"
						onclick={() => remove(i)}
						aria-label={m.admin_chip_remove({ label: tag })}
						class="-my-2.5 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground md:my-0 md:mr-0 md:h-6 md:w-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<X class="h-3.5 w-3.5" aria-hidden="true" />
					</button>
					<input type="hidden" {name} value={tag} />
				</li>
			{/each}
		</ul>
	{/if}
</div>
