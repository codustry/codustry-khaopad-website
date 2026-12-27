<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { onMount, tick } from 'svelte';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button, Label } from '$lib/components/ui';
	import {
		Page,
		Card,
		Banner,
		SaveBar,
		DirtyState,
		guardUnsavedChanges
	} from '$lib/components/admin';
	import { ExternalLink } from '@lucide/svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// Seeded once (singleton settings page, same as /admin/settings):
	// re-seeding on invalidation would clobber in-progress edits.
	// svelte-ignore state_referenced_locally
	let blocked = $state<string[]>([...data.blockedBots]);
	// svelte-ignore state_referenced_locally
	let custom = $state(data.custom);
	// svelte-ignore state_referenced_locally
	let agentsOverride = $state(data.agentsOverride);
	let saving = $state(false);
	const ROBOTS_PLACEHOLDER = 'User-agent: Bingbot\nCrawl-delay: 5';

	const PURPOSE: Record<string, () => string> = {
		training: m.seo_ai_purpose_training,
		search: m.seo_ai_purpose_search
	};

	const ERRORS: Record<string, (line: string) => string> = {
		too_long: () => m.seo_robots_error_too_long(),
		invalid_line: (line) => m.seo_robots_error_invalid_line({ line }),
		needs_user_agent: (line) => m.seo_robots_error_needs_user_agent({ line }),
		agents_too_long: () => m.seo_agents_error_too_long()
	};

	function applyPreset(preset: 'allow_all' | 'block_training' | 'block_all') {
		blocked =
			preset === 'allow_all'
				? []
				: data.crawlers
						.filter((c) => preset === 'block_all' || c.purpose === 'training')
						.map((c) => c.token);
		// Checkbox state changed without an input event: refresh the bar.
		void tick().then(() => dirty.update(snapshotForm()));
	}

	function useGenerated() {
		agentsOverride = data.generatedAgentsMd.trim();
		void tick().then(() => dirty.update(snapshotForm()));
	}

	let formEl = $state<HTMLFormElement | null>(null);
	const dirty = new DirtyState('');
	function snapshotForm(): string {
		if (!formEl) return '';
		return JSON.stringify([...new FormData(formEl).entries()].map(([k, v]) => [k, String(v)]));
	}
	onMount(() => dirty.reset(snapshotForm()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());
</script>

<svelte:head>
	<title>{m.seo_settings_title()} — {adminBrand()}</title>
</svelte:head>

<Page width="narrow" title={m.seo_settings_title()} description={m.seo_settings_help()} backHref={resolve('/(admin)/admin/settings')} backLabel={m.cms_settings()}>
	<form
		method="POST"
		bind:this={formEl}
		oninput={() => dirty.update(snapshotForm())}
		onchange={() => dirty.update(snapshotForm())}
		use:enhance={() => {
			saving = true;
			dirty.beginSave();
			return async ({ update, result }) => {
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') dirty.commit(snapshotForm());
				else dirty.abortSave();
			};
		}}
		class="space-y-5"
	>
		{#if form && 'error' in form && form.error}
			<Banner tone="critical">
				{ERRORS[form.error]?.(String(form.line ?? '')) ?? m.seo_settings_error_generic()}
			</Banner>
		{:else if form && 'ok' in form && form.ok}
			<Banner tone="success">{m.seo_settings_saved()}</Banner>
		{/if}
		{#if !data.isProduction}
			<Banner tone="attention">{m.seo_robots_non_production()}</Banner>
		{/if}

		<Card title={m.seo_ai_crawlers_title()} description={m.seo_ai_crawlers_help()}>
			<div class="space-y-4">
				<div class="flex flex-wrap gap-2" role="group" aria-label={m.seo_ai_presets()}>
					<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('allow_all')}>
						{m.seo_ai_preset_allow_all()}
					</Button>
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => applyPreset('block_training')}
					>
						{m.seo_ai_preset_block_training()}
					</Button>
					<Button type="button" variant="outline" size="sm" onclick={() => applyPreset('block_all')}>
						{m.seo_ai_preset_block_all()}
					</Button>
				</div>
				<fieldset>
					<legend class="mb-2 text-sm font-medium">{m.seo_ai_block_legend()}</legend>
					<ul class="grid gap-2 sm:grid-cols-2">
						{#each data.crawlers as c (c.token)}
							<li>
								<label
									class="flex min-h-11 items-start gap-3 rounded-md border border-border px-3 py-2 sm:min-h-0"
								>
									<input
										type="checkbox"
										name="blocked_bot"
										value={c.token}
										bind:group={blocked}
										class="mt-0.5 size-4 shrink-0 accent-foreground"
									/>
									<span class="min-w-0">
										<span class="block font-mono text-sm">{c.token}</span>
										<span class="block text-xs text-muted-foreground">
											{c.operator} · {PURPOSE[c.purpose]?.()}
										</span>
									</span>
								</label>
							</li>
						{/each}
					</ul>
				</fieldset>
			</div>
		</Card>

		<Card title={m.seo_robots_custom_title()} description={m.seo_robots_custom_help()}>
			<div class="space-y-4">
				<div class="space-y-2">
					<Label for="robots-custom">{m.seo_robots_custom_label()}</Label>
					<textarea
						id="robots-custom"
						name="robots_custom"
						rows="6"
						maxlength={5000}
						spellcheck="false"
						placeholder={ROBOTS_PLACEHOLDER}
						bind:value={custom}
						class="w-full rounded-md border border-input bg-transparent px-3 py-2 type-control font-mono shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
					></textarea>
				</div>
				<details class="rounded-md border border-border">
					<summary class="type-label flex min-h-11 cursor-pointer items-center px-3 md:min-h-9">
						{m.seo_robots_preview()}
					</summary>
					<pre
						class="overflow-x-auto border-t border-border bg-muted/40 px-3 py-2 text-xs">{data.robotsPreview}</pre>
				</details>
				<p class="type-help ink-subdued">{m.seo_cache_note()}</p>
			</div>
		</Card>

		<Card title={m.seo_agents_title()} description={m.seo_agents_help()}>
			<div class="space-y-4">
				<div class="flex flex-wrap gap-2">
					<Button href={resolve('/agents.md')} variant="outline" size="sm" target="_blank" rel="noopener">
						/agents.md <ExternalLink class="size-3.5" aria-hidden="true" />
					</Button>
					<Button href={resolve('/llms.txt')} variant="outline" size="sm" target="_blank" rel="noopener">
						/llms.txt <ExternalLink class="size-3.5" aria-hidden="true" />
					</Button>
				</div>
				<details class="rounded-md border border-border">
					<summary class="type-label flex min-h-11 cursor-pointer items-center px-3 md:min-h-9">
						{m.seo_agents_generated()}
					</summary>
					<pre
						class="max-h-80 overflow-auto border-t border-border bg-muted/40 px-3 py-2 text-xs whitespace-pre-wrap">{data.generatedAgentsMd}</pre>
				</details>
				<div class="space-y-2">
					<div class="flex flex-wrap items-end justify-between gap-2">
						<Label for="agents-md">{m.seo_agents_override_label()}</Label>
						<Button type="button" variant="ghost" size="sm" onclick={useGenerated}>
							{m.seo_agents_start_from_generated()}
						</Button>
					</div>
					<textarea
						id="agents-md"
						name="agents_md"
						rows="10"
						maxlength={data.maxAgentsLength}
						bind:value={agentsOverride}
						aria-describedby="agents-md-help"
						class="w-full rounded-md border border-input bg-transparent px-3 py-2 type-control font-mono shadow-xs focus:outline-none focus:ring-2 focus:ring-ring"
					></textarea>
					<p id="agents-md-help" class="type-help ink-subdued">
						{m.seo_agents_override_help()}
					</p>
				</div>
			</div>
		</Card>

		<SaveBar dirty={dirty.dirty} {saving} saveLabel={m.cms_settings_save()} />
	</form>
</Page>
