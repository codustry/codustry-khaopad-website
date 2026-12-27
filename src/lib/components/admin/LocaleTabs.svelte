<script lang="ts" module>
	/**
	 * Per-locale completeness, shown as a dot on the tab.
	 *
	 * - `complete`: the locale has its content.
	 * - `missing`: a required field for this locale is empty (red dot).
	 * - `empty`: optional locale with nothing in it yet (no dot).
	 * - `untranslated`: optional locale the shop should still fill in
	 *   (amber dot), e.g. a product with no Thai title.
	 */
	export type LocaleTabState = 'complete' | 'missing' | 'empty' | 'untranslated';

	export type LocaleTab = {
		code: string;
		label: string;
		state?: LocaleTabState;
	};
</script>

<script lang="ts">
	/**
	 * A segmented `EN | TH` switch for localized editors.
	 *
	 * ## Every panel stays in the DOM
	 *
	 * Inactive panels are `hidden`, never unmounted. The editor forms post
	 * both locales in one request and snapshot both for the unsaved-changes
	 * guard; unmounting a panel would drop its fields from the POST body and
	 * silently blank that locale on save.
	 *
	 * ## Invalid fields in a hidden panel
	 *
	 * A browser cannot focus or show the validation bubble for a `required`
	 * field inside a `hidden` panel, so submit would fail with no visible
	 * reason. `invalid` does not bubble, but it can be captured: on capture we
	 * un-hide that panel synchronously (before the browser tries to focus the
	 * field) and make its tab active.
	 */
	import { cn } from '$lib/utils';
	import * as m from '$lib/paraglide/messages';
	import type { Snippet } from 'svelte';

	let {
		locales,
		active = $bindable(locales[0]?.code ?? ''),
		label,
		panel,
		class: className = ''
	}: {
		locales: LocaleTab[];
		active?: string;
		/** Accessible name of the tab list. */
		label?: string;
		/** Rendered once per locale; receives the locale code. */
		panel: Snippet<[string]>;
		class?: string;
	} = $props();

	const uid = $props.id();
	const tabId = (code: string) => `${uid}-tab-${code}`;
	const panelId = (code: string) => `${uid}-panel-${code}`;

	let tabEls: Record<string, HTMLButtonElement | null> = $state({});

	function onKeydown(event: KeyboardEvent, index: number) {
		let next = -1;
		if (event.key === 'ArrowRight') next = (index + 1) % locales.length;
		else if (event.key === 'ArrowLeft') next = (index - 1 + locales.length) % locales.length;
		else if (event.key === 'Home') next = 0;
		else if (event.key === 'End') next = locales.length - 1;
		if (next < 0) return;
		event.preventDefault();
		active = locales[next].code;
		tabEls[locales[next].code]?.focus();
	}

	function onInvalidCapture(event: Event) {
		const target = event.target as HTMLElement | null;
		const panelEl = target?.closest<HTMLElement>('[data-locale-panel]');
		if (!panelEl || !panelEl.hidden) return;
		// Synchronous DOM change: the browser focuses the first invalid
		// control right after dispatching `invalid`, before Svelte flushes.
		panelEl.hidden = false;
		active = panelEl.dataset.localePanel ?? active;
	}

	function stateLabel(state: LocaleTabState | undefined): string | null {
		if (state === 'missing') return m.admin_locale_missing();
		if (state === 'complete') return m.admin_locale_complete();
		if (state === 'untranslated') return m.admin_locale_untranslated();
		return null;
	}
</script>

<div class={cn('min-w-0', className)} oninvalidcapture={onInvalidCapture}>
	<div
		role="tablist"
		aria-label={label ?? m.admin_locale_tabs_label()}
		class="inline-flex items-center gap-1 rounded-[var(--admin-radius-control)] border border-border bg-muted p-0.5"
	>
		{#each locales as loc, i (loc.code)}
			{@const selected = active === loc.code}
			{@const sl = stateLabel(loc.state)}
			<button
				bind:this={tabEls[loc.code]}
				type="button"
				role="tab"
				id={tabId(loc.code)}
				aria-selected={selected}
				aria-controls={panelId(loc.code)}
				tabindex={selected ? 0 : -1}
				onclick={() => (active = loc.code)}
				onkeydown={(e) => onKeydown(e, i)}
				class={cn(
					'inline-flex min-h-11 items-center gap-1.5 rounded-[calc(var(--admin-radius-control)-2px)] px-3 text-sm font-medium md:min-h-9 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
					selected
						? 'bg-card text-foreground shadow-sm'
						: 'text-muted-foreground hover:text-foreground'
				)}
			>
				{loc.label}
				{#if loc.state === 'missing'}
					<span class="h-1.5 w-1.5 rounded-full bg-destructive" aria-hidden="true"></span>
				{:else if loc.state === 'untranslated'}
					<span
						class="h-1.5 w-1.5 rounded-full bg-[color:var(--admin-attention-text)]"
						aria-hidden="true"
					></span>
				{:else if loc.state === 'complete'}
					<span
						class="h-1.5 w-1.5 rounded-full bg-[color:var(--admin-success-text)]"
						aria-hidden="true"
					></span>
				{/if}
				{#if sl}<span class="sr-only">({sl})</span>{/if}
			</button>
		{/each}
	</div>

	{#each locales as loc (loc.code)}
		<div
			role="tabpanel"
			id={panelId(loc.code)}
			aria-labelledby={tabId(loc.code)}
			data-locale-panel={loc.code}
			hidden={active !== loc.code}
			class="mt-4 space-y-4"
		>
			{@render panel(loc.code)}
		</div>
	{/each}
</div>
