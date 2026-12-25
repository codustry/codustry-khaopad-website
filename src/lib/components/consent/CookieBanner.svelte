<script lang="ts">
	import { invalidateAll } from '$app/navigation';
	import { tick } from 'svelte';
	import * as m from '$lib/paraglide/messages';
	import { needsPrompt, type ConsentRecord } from '$lib/consent';

	/**
	 * Consent banner and "manage" sheet (PDPA consent v2).
	 *
	 * - The banner offers Reject all and Accept all with EQUAL weight (same
	 *   size, same style, side by side) plus a way into per-purpose choices.
	 *   Nothing is pre-ticked.
	 * - It shows when the visitor has not decided, or decided under an older
	 *   policy version (`needsPrompt`); their previous choices stay in effect
	 *   until they answer.
	 * - The sheet holds the same choices per purpose. It also opens from any
	 *   `[data-consent-manage]` element (the footer's "Privacy settings"
	 *   link, the account page) so a decision can be changed or withdrawn as
	 *   easily as it was given. The layout owns `manageOpen`.
	 * - Every save goes to /api/consent, which logs it server-side.
	 */
	type Source = 'banner' | 'footer' | 'account';

	let {
		consent,
		policyVersion,
		privacyHref,
		manageOpen = $bindable(false),
		manageSource = 'footer',
		onchange,
	}: {
		consent: ConsentRecord;
		/** Operator's current policy version (site setting). */
		policyVersion?: string;
		privacyHref?: string;
		/** Sheet visibility; bound by the layout. */
		manageOpen?: boolean;
		/** Where the sheet was opened from, for the consent log. */
		manageSource?: Source;
		/** Called with the saved record, so the layout can update its state. */
		onchange?: (next: ConsentRecord) => void;
	} = $props();

	let saving = $state(false);
	let failed = $state(false);
	let acceptAnalytics = $state(false);
	let acceptMarketing = $state(false);
	let acceptPersonalisation = $state(false);
	let sheetEl = $state<HTMLElement | null>(null);
	let openedFromBanner = $state(false);

	const prompt = $derived(needsPrompt(consent, policyVersion ?? ''));
	const reprompt = $derived(prompt && !!consent.ts);

	// Re-sync the toggles with the saved record whenever the sheet opens.
	$effect(() => {
		if (manageOpen) {
			acceptAnalytics = consent.analytics;
			acceptMarketing = consent.marketing;
			acceptPersonalisation = consent.personalisation;
			failed = false;
			void tick().then(() => sheetEl?.focus());
		}
	});

	function openSheet() {
		openedFromBanner = true;
		manageOpen = true;
	}

	function closeSheet() {
		manageOpen = false;
		openedFromBanner = false;
	}

	async function save(verdict: 'all' | 'none' | 'custom') {
		saving = true;
		failed = false;
		try {
			const pick =
				verdict === 'all'
					? { a: true, mk: true, p: true }
					: verdict === 'none'
						? { a: false, mk: false, p: false }
						: { a: acceptAnalytics, mk: acceptMarketing, p: acceptPersonalisation };
			const body = new FormData();
			if (pick.a) body.append('analytics', '1');
			if (pick.mk) body.append('marketing', '1');
			if (pick.p) body.append('personalisation', '1');
			body.append('source', manageOpen && !openedFromBanner ? manageSource : 'banner');
			// Lets the server attribute this first visit (it was rendered
			// before consent existed). Ignored unless analytics is granted.
			body.append('landing', location.pathname + location.search);
			body.append('referrer', document.referrer);
			const res = await fetch('/api/consent', { method: 'POST', body });
			const saved = res.ok
				? ((await res.json().catch(() => null)) as { consent?: ConsentRecord } | null)
				: null;
			if (!saved?.consent) {
				failed = true;
				return;
			}
			onchange?.(saved.consent);
			closeSheet();
			await invalidateAll();
		} catch {
			failed = true;
		} finally {
			saving = false;
		}
	}

	function onKeydown(e: KeyboardEvent) {
		if (manageOpen && e.key === 'Escape') closeSheet();
	}

	// Equal weight: Accept all and Reject all share one class string.
	const choiceBtn =
		'min-h-11 flex-1 rounded-md bg-primary px-4 py-2 text-sm font-medium text-primary-foreground hover:opacity-90 disabled:opacity-50 sm:flex-none';
	const quietBtn =
		'min-h-11 rounded-md border border-border px-4 py-2 text-sm hover:bg-muted disabled:opacity-50';

	const purposes = [
		{ id: 'analytics', label: m.cookie_cat_analytics, help: m.cookie_cat_analytics_help },
		{ id: 'marketing', label: m.cookie_cat_marketing, help: m.cookie_cat_marketing_help },
		{
			id: 'personalisation',
			label: m.cookie_cat_personalisation,
			help: m.cookie_cat_personalisation_help,
		},
	] as const;
</script>

<svelte:window onkeydown={onKeydown} />

{#if prompt && !manageOpen}
	<div
		class="fixed inset-x-0 bottom-0 z-50 border-t border-border bg-background/95 backdrop-blur-sm shadow-lg"
		role="region"
		aria-live="polite"
		aria-label={m.cookie_banner_title()}
		data-consent-banner
	>
		<div
			class="container mx-auto max-w-7xl px-4 py-4 flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"
		>
			<!--
				max-w-prose on the copy: without it this paragraph ran the full
				viewport width (163 characters per line on a 1920px display,
				against the 45-75ch guideline) — the worst property for text
				asking someone to make a privacy decision.
			-->
			<div class="flex-1 max-w-prose text-sm text-muted-foreground">
				<p class="font-medium text-foreground mb-1">{m.cookie_banner_title()}</p>
				<p>
					{reprompt ? m.cookie_reprompt_body() : m.cookie_banner_body()}
					{#if privacyHref}
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- privacy href is operator-supplied; not a build-time route -->
						<a href={privacyHref} class="underline hover:text-foreground"
							>{m.cookie_banner_learn_more()}</a
						>
					{/if}
				</p>
				{#if failed}
					<p class="mt-2 text-destructive" role="alert">{m.cookie_save_failed()}</p>
				{/if}
			</div>
			<div class="flex flex-col gap-2 sm:flex-row sm:items-center shrink-0">
				<div class="flex gap-2">
					<button type="button" disabled={saving} onclick={() => save('none')} class={choiceBtn}>
						{m.cookie_reject()}
					</button>
					<button type="button" disabled={saving} onclick={() => save('all')} class={choiceBtn}>
						{m.cookie_accept_all()}
					</button>
				</div>
				<button type="button" onclick={openSheet} class={quietBtn}>
					{m.cookie_customize()}
				</button>
			</div>
		</div>
	</div>
{/if}

{#if manageOpen}
	<div class="fixed inset-0 z-[55] flex items-end justify-center sm:items-center">
		<button
			type="button"
			class="absolute inset-0 bg-black/40"
			aria-label={m.cookie_close()}
			tabindex="-1"
			onclick={closeSheet}
		></button>
		<div
			bind:this={sheetEl}
			class="relative max-h-[90vh] w-full overflow-y-auto rounded-t-xl border border-border bg-background p-5 shadow-xl focus:outline-none sm:max-w-lg sm:rounded-xl"
			role="dialog"
			aria-modal="true"
			aria-labelledby="consent-sheet-title"
			tabindex="-1"
			data-consent-sheet
		>
			<div class="mb-3 flex items-start justify-between gap-4">
				<h2 id="consent-sheet-title" class="text-base font-semibold">
					{m.cookie_manage_title()}
				</h2>
				<button
					type="button"
					onclick={closeSheet}
					class="min-h-11 rounded-md px-3 text-sm hover:bg-muted"
				>
					{m.cookie_close()}
				</button>
			</div>
			<p class="mb-4 text-sm text-muted-foreground">
				{m.cookie_manage_intro()}
				{#if privacyHref}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- privacy href is operator-supplied; not a build-time route -->
					<a href={privacyHref} class="underline hover:text-foreground"
						>{m.cookie_banner_learn_more()}</a
					>
				{/if}
			</p>

			<ul class="space-y-3">
				<li class="flex items-start justify-between gap-4 rounded-md border border-border p-3">
					<div class="text-sm">
						<p class="font-medium">{m.cookie_cat_functional()}</p>
						<p class="text-muted-foreground">{m.cookie_cat_functional_help()}</p>
					</div>
					<span class="shrink-0 text-sm text-muted-foreground">{m.cookie_always_on()}</span>
				</li>
				{#each purposes as purpose (purpose.id)}
					<li class="rounded-md border border-border p-3">
						<label class="flex cursor-pointer items-start justify-between gap-4">
							<span class="text-sm">
								<span class="block font-medium">{purpose.label()}</span>
								<span class="block text-muted-foreground">{purpose.help()}</span>
							</span>
							{#if purpose.id === 'analytics'}
								<input
									type="checkbox"
									role="switch"
									name="analytics"
									bind:checked={acceptAnalytics}
									class="mt-1 h-5 w-5 shrink-0 accent-primary"
								/>
							{:else if purpose.id === 'marketing'}
								<input
									type="checkbox"
									role="switch"
									name="marketing"
									bind:checked={acceptMarketing}
									class="mt-1 h-5 w-5 shrink-0 accent-primary"
								/>
							{:else}
								<input
									type="checkbox"
									role="switch"
									name="personalisation"
									bind:checked={acceptPersonalisation}
									class="mt-1 h-5 w-5 shrink-0 accent-primary"
								/>
							{/if}
						</label>
					</li>
				{/each}
			</ul>

			{#if failed}
				<p class="mt-3 text-sm text-destructive" role="alert">{m.cookie_save_failed()}</p>
			{/if}

			<div class="mt-5 flex flex-col gap-2 sm:flex-row">
				<button type="button" disabled={saving} onclick={() => save('none')} class={choiceBtn}>
					{m.cookie_reject()}
				</button>
				<button type="button" disabled={saving} onclick={() => save('all')} class={choiceBtn}>
					{m.cookie_accept_all()}
				</button>
				<button
					type="button"
					disabled={saving}
					onclick={() => save('custom')}
					class="{quietBtn} sm:flex-1"
				>
					{m.cookie_save_choices()}
				</button>
			</div>
		</div>
	</div>
{/if}
