<script lang="ts">
	import { isoToLocalInput, localInputOffset, TZ_OFFSET_FIELD } from '$lib/datetime-local';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { slugify } from '$lib/utils';
	import MarkdownEditor from '$lib/components/editor/MarkdownEditor.svelte';
	import SaveBar from '$lib/components/admin/SaveBar.svelte';
	import Card from '$lib/components/admin/Card.svelte';
	import ResourceLayout from '$lib/components/admin/ResourceLayout.svelte';
	import Select from '$lib/components/admin/Select.svelte';
	import LocaleTabs, { type LocaleTabState } from '$lib/components/admin/LocaleTabs.svelte';
	import { toast } from '$lib/components/admin/toast.svelte';
	import { DirtyState, guardUnsavedChanges } from '$lib/components/admin/dirty-state.svelte';
	import type { PageRecord } from '$lib/server/content/types';

	type Values = {
		titleEn: string;
		bodyEn: string;
		seoTitleEn: string;
		seoDescriptionEn: string;
		titleTh: string;
		bodyTh: string;
		seoTitleTh: string;
		seoDescriptionTh: string;
		slugInput: string;
		template: PageRecord['template'];
		status: PageRecord['status'];
		publishedAtLocal: string;
	};

	let {
		existing = null,
		formState = null,
		action = '',
		submitLabel,
		id = 'page-form',
		// Written by the $effect below; the parent reads it via bind:saving.
		saving = $bindable(false),
	}: {
		existing?: PageRecord | null;
		formState?: { error?: string; values?: Partial<Values> } | null;
		action?: string;
		submitLabel: string;
		/** Form id, so the page header's Save button can submit it. */
		id?: string;
		/** True while a save is in flight; the header button reads it. */
		saving?: boolean;
	} = $props();

	const initial = (): Values => ({
		titleEn: formState?.values?.titleEn ?? existing?.localizations.en?.title ?? '',
		bodyEn: formState?.values?.bodyEn ?? existing?.localizations.en?.body ?? '',
		seoTitleEn: formState?.values?.seoTitleEn ?? existing?.localizations.en?.seoTitle ?? '',
		seoDescriptionEn:
			formState?.values?.seoDescriptionEn ?? existing?.localizations.en?.seoDescription ?? '',
		titleTh: formState?.values?.titleTh ?? existing?.localizations.th?.title ?? '',
		bodyTh: formState?.values?.bodyTh ?? existing?.localizations.th?.body ?? '',
		seoTitleTh: formState?.values?.seoTitleTh ?? existing?.localizations.th?.seoTitle ?? '',
		seoDescriptionTh:
			formState?.values?.seoDescriptionTh ?? existing?.localizations.th?.seoDescription ?? '',
		slugInput: formState?.values?.slugInput ?? existing?.slug ?? '',
		template: formState?.values?.template ?? existing?.template ?? 'default',
		status: formState?.values?.status ?? existing?.status ?? 'draft',
		publishedAtLocal:
			formState?.values?.publishedAtLocal ?? isoToLocalInput(existing?.publishedAt) ?? '',
	});


	const seed = initial();
	let titleEn = $state(seed.titleEn);
	let bodyEn = $state(seed.bodyEn);
	let seoTitleEn = $state(seed.seoTitleEn);
	let seoDescriptionEn = $state(seed.seoDescriptionEn);
	let titleTh = $state(seed.titleTh);
	let bodyTh = $state(seed.bodyTh);
	let seoTitleTh = $state(seed.seoTitleTh);
	let seoDescriptionTh = $state(seed.seoDescriptionTh);
	let slugInput = $state(seed.slugInput);
	let template = $state<PageRecord['template']>(seed.template);
	let status = $state<PageRecord['status']>(seed.status);
	let publishedAtLocal = $state(seed.publishedAtLocal);
	let loading = $state(false);

	let slugTouched = $state(Boolean(seed.slugInput));
	const derivedSlug = $derived(slugify(titleEn));
	const displayedSlug = $derived(slugTouched ? slugInput : derivedSlug);

	function onSlugInput(e: Event) {
		slugTouched = true;
		slugInput = (e.target as HTMLInputElement).value;
	}

	const draftScope = $derived(existing?.id ?? 'new');
	let editorEn = $state<{ clearDraft: () => void } | null>(null);
	let editorTh = $state<{ clearDraft: () => void } | null>(null);

	$effect(() => {
		saving = loading;
	});

	let activeLocale = $state('en');
	const enState = $derived<LocaleTabState>(
		titleEn.trim() && bodyEn.trim() ? 'complete' : 'missing'
	);
	const thState = $derived<LocaleTabState>(
		!titleTh.trim() && !bodyTh.trim()
			? 'empty'
			: titleTh.trim() && bodyTh.trim()
				? 'complete'
				: 'missing'
	);

	const TEMPLATES: Array<{ value: PageRecord['template']; label: () => string }> = [
		{ value: 'default', label: m.admin_page_template_default },
		{ value: 'landing', label: m.admin_page_template_landing },
		{ value: 'legal', label: m.admin_page_template_legal },
	];

	const inputClass =
		'mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-base shadow-sm sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';

	// Same dirty model as the article editor: serialise the tracked
	// fields so typing and undoing reads as clean again.
	const snapshot = () =>
		JSON.stringify([
			titleEn, bodyEn, seoTitleEn, seoDescriptionEn,
			titleTh, bodyTh, seoTitleTh, seoDescriptionTh,
			slugInput, template, status, publishedAtLocal,
		]);
	const dirty = new DirtyState(snapshot());
	$effect(() => dirty.update(snapshot()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());
</script>

{#snippet localeFields(locale: 'en' | 'th')}
	{@const en = locale === 'en'}
	<p class="text-[13px] leading-[18px] text-muted-foreground">
		{en ? m.cms_article_en_required_help() : m.cms_article_th_optional_help()}
	</p>
	{#if en}
		<label class="block">
			<span class="text-sm font-medium">
				{m.cms_title_en()}<span class="text-destructive" aria-hidden="true">*</span>
			</span>
			<input name="title_en" bind:value={titleEn} required class={inputClass} />
		</label>
		<div class="block">
			<label for="body_en" class="text-sm font-medium">{m.cms_body()}</label>
			<div class="mt-1">
				<MarkdownEditor
					bind:this={editorEn}
					bind:value={bodyEn}
					name="body_en"
					required
					rows={14}
					draftKey={`page:${draftScope}:body_en`}
				/>
			</div>
		</div>
	{:else}
		<label class="block">
			<span class="text-sm font-medium">{m.cms_title_th()}</span>
			<input name="title_th" bind:value={titleTh} class={inputClass} />
		</label>
		<div class="block">
			<label for="body_th" class="text-sm font-medium">{m.cms_body()}</label>
			<div class="mt-1">
				<MarkdownEditor
					bind:this={editorTh}
					bind:value={bodyTh}
					name="body_th"
					rows={14}
					draftKey={`page:${draftScope}:body_th`}
				/>
			</div>
		</div>
	{/if}
	<details class="rounded-[var(--admin-radius-control)] border border-border" open={en}>
		<summary
			class="type-label flex min-h-11 cursor-pointer items-center rounded-[var(--admin-radius-control)] px-3 hover:bg-muted md:min-h-9"
		>
			{m.cms_seo_section()}
		</summary>
		<div class="space-y-3 border-t border-border p-3">
			{#if en}
				<label class="block">
					<span class="text-sm font-medium">{m.cms_seo_title_label()}</span>
					<input name="seo_title_en" bind:value={seoTitleEn} placeholder={titleEn} class={inputClass} />
				</label>
				<label class="block">
					<span class="text-sm font-medium">{m.cms_seo_description_label()}</span>
					<textarea name="seo_description_en" bind:value={seoDescriptionEn} rows="2" class={inputClass}
					></textarea>
				</label>
			{:else}
				<label class="block">
					<span class="text-sm font-medium">{m.cms_seo_title_label()}</span>
					<input name="seo_title_th" bind:value={seoTitleTh} placeholder={titleTh} class={inputClass} />
				</label>
				<label class="block">
					<span class="text-sm font-medium">{m.cms_seo_description_label()}</span>
					<textarea name="seo_description_th" bind:value={seoDescriptionTh} rows="2" class={inputClass}
					></textarea>
				</label>
			{/if}
		</div>
	</details>
{/snippet}

<form
	{id}
	method="POST"
	{action}
	use:enhance={() => {
		loading = true;
		// Mutes the navigate-away guard during the save (create ends in a
		// redirect, which would otherwise prompt about "unsaved" changes).
		dirty.beginSave();
		return async ({ update, result }) => {
			await update();
			loading = false;
			if (result.type === 'success' || result.type === 'redirect') {
				dirty.commit(snapshot());
				if (result.type === 'success') toast.success(m.admin_toast_saved());
				editorEn?.clearDraft();
				editorTh?.clearDraft();
			} else {
				dirty.abortSave();
			}
		};
	}}
>
	{#if formState?.error}
		<div
			role="alert"
			class="mb-4 rounded-[var(--admin-radius-card)] border border-destructive/30 bg-destructive/10 p-3 text-sm text-destructive"
		>
			{formState.error}
		</div>
	{/if}

	<!-- Field names are unchanged, so the save action reads the same POST body. -->
	<ResourceLayout>
		{#snippet main()}
			<Card title={m.admin_page_content()}>
				<LocaleTabs
					locales={[
						{ code: 'en', label: m.admin_article_content_en(), state: enState },
						{ code: 'th', label: m.admin_article_content_th(), state: thState }
					]}
					bind:active={activeLocale}
				>
					{#snippet panel(code)}
						{@render localeFields(code === 'th' ? 'th' : 'en')}
					{/snippet}
				</LocaleTabs>
			</Card>
		{/snippet}

		{#snippet priority()}
			<Card title={m.col_status()}>
				<label class="block">
					<span class="sr-only">{m.col_status()}</span>
					<Select name="status" bind:value={status}>
						<option value="draft">{m.status_draft()}</option>
						<option value="published">{m.status_published()}</option>
					</Select>
				</label>
				<label class="block">
					<span class="text-sm font-medium">{m.cms_published_at()}</span>
					<input type="datetime-local" name="published_at_local" bind:value={publishedAtLocal} class={inputClass} />
					<!-- The browser's UTC offset for this instant, so the server reads the
						zone-less value in the editor's zone rather than its own. -->
					<input type="hidden" name={TZ_OFFSET_FIELD} value={localInputOffset(publishedAtLocal)} />
					<span class="mt-1.5 block text-[13px] leading-[18px] text-muted-foreground">
						{m.cms_published_at_help()}
					</span>
				</label>
			</Card>
		{/snippet}

		{#snippet aside()}
			<Card title={m.admin_page_settings()}>
				<label class="block">
					<span class="text-sm font-medium">{m.cms_pages_template()}</span>
					<Select name="template" bind:value={template} class="mt-1">
						{#each TEMPLATES as t (t.value)}
							<option value={t.value}>{t.label()}</option>
						{/each}
					</Select>
				</label>
				<label class="block">
					<span class="text-sm font-medium">{m.cms_slug()}</span>
					<input
						name="slug"
						value={displayedSlug}
						oninput={onSlugInput}
						placeholder={derivedSlug}
						class={`${inputClass} font-mono`}
					/>
					<span class="mt-1.5 block text-[13px] leading-[18px] text-muted-foreground">
						{m.cms_pages_slug_help()}
					</span>
				</label>
			</Card>
		{/snippet}
	</ResourceLayout>

	<SaveBar dirty={dirty.dirty} saving={loading} saveLabel={submitLabel} alwaysVisible={!existing} />
</form>
