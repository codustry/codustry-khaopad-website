<script lang="ts">
	import { isoToLocalInput, localInputOffset, TZ_OFFSET_FIELD } from '$lib/datetime-local';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { slugify } from '$lib/utils';
	import type {
		ArticleRecord,
		CategoryRecord,
		CommentsMode,
		TagRecord,
	} from '$lib/server/content/types';
	import MarkdownEditor from '$lib/components/editor/MarkdownEditor.svelte';
	import SaveBar from '$lib/components/admin/SaveBar.svelte';
	import Card from '$lib/components/admin/Card.svelte';
	import ResourceLayout from '$lib/components/admin/ResourceLayout.svelte';
	import Select from '$lib/components/admin/Select.svelte';
	import LocaleTabs, { type LocaleTabState } from '$lib/components/admin/LocaleTabs.svelte';
	import MediaField from '$lib/components/admin/MediaField.svelte';
	import { toast } from '$lib/components/admin/toast.svelte';
	import { DirtyState, guardUnsavedChanges } from '$lib/components/admin/dirty-state.svelte';
	import type { Snippet } from 'svelte';
	import { newArticleSubmitLabel } from './article-status';

	type Values = {
		titleEn: string;
		excerptEn: string;
		bodyEn: string;
		seoTitleEn: string;
		seoDescriptionEn: string;
		titleTh: string;
		excerptTh: string;
		bodyTh: string;
		seoTitleTh: string;
		seoDescriptionTh: string;
		slugInput: string;
		status: ArticleRecord['status'];
		coverMediaId: string;
		categoryId: string;
		tagIds: string[];
		/** "yyyy-MM-ddThh:mm" for the local datetime input; "" means publish immediately */
		publishedAtLocal: string;
		/** v2.0c per-article comment policy. */
		commentsMode: CommentsMode;
	};

	let {
		existing = null,
		formState = null,
		action = '',
		submitLabel,
		categories = [],
		tags = [],
		id = 'article-form',
		asideExtra,
		// Written by the $effect below and read by the parent through
		// bind:saving; the rule cannot see a bindable prop's reader.
		// eslint-disable-next-line no-useless-assignment
		saving = $bindable(false),
		resolvedSubmitLabel = $bindable(''),
	}: {
		existing?: ArticleRecord | null;
		formState?: { error?: string; values?: Partial<Values> } | null;
		action?: string;
		/** Omit on a new article: the label then follows the status (Save draft / Publish / Schedule). */
		submitLabel?: string;
		categories?: CategoryRecord[];
		tags?: TagRecord[];
		/** Form id, so the page header's Save button can submit it. */
		id?: string;
		/** Extra sidebar cards from the page (e.g. Insights). */
		asideExtra?: Snippet;
		/** True while a save is in flight; the header button reads it. */
		saving?: boolean;
		/** The save label in use, for the page header's button. */
		resolvedSubmitLabel?: string;
	} = $props();

	// Seed initial values once from (in priority): failed-submit echo → existing record → blanks.
	// These are untracked reads on purpose: we only want to seed on mount, not re-seed on prop changes.
	const initialValues = (): Values => ({
		titleEn: formState?.values?.titleEn ?? existing?.localizations.en?.title ?? '',
		excerptEn: formState?.values?.excerptEn ?? existing?.localizations.en?.excerpt ?? '',
		bodyEn: formState?.values?.bodyEn ?? existing?.localizations.en?.body ?? '',
		seoTitleEn: formState?.values?.seoTitleEn ?? existing?.localizations.en?.seoTitle ?? '',
		seoDescriptionEn:
			formState?.values?.seoDescriptionEn ?? existing?.localizations.en?.seoDescription ?? '',
		titleTh: formState?.values?.titleTh ?? existing?.localizations.th?.title ?? '',
		excerptTh: formState?.values?.excerptTh ?? existing?.localizations.th?.excerpt ?? '',
		bodyTh: formState?.values?.bodyTh ?? existing?.localizations.th?.body ?? '',
		seoTitleTh: formState?.values?.seoTitleTh ?? existing?.localizations.th?.seoTitle ?? '',
		seoDescriptionTh:
			formState?.values?.seoDescriptionTh ?? existing?.localizations.th?.seoDescription ?? '',
		slugInput: formState?.values?.slugInput ?? existing?.slug ?? '',
		status: formState?.values?.status ?? existing?.status ?? 'draft',
		coverMediaId: formState?.values?.coverMediaId ?? existing?.coverMediaId ?? '',
		categoryId: formState?.values?.categoryId ?? existing?.categoryId ?? '',
		tagIds: formState?.values?.tagIds ?? existing?.tagIds ?? [],
		publishedAtLocal:
			formState?.values?.publishedAtLocal ?? isoToLocalInput(existing?.publishedAt) ?? '',
		commentsMode:
			formState?.values?.commentsMode ?? existing?.commentsMode ?? 'inherit',
	});

	const seed = initialValues();

	let titleEn = $state(seed.titleEn);
	let excerptEn = $state(seed.excerptEn);
	let bodyEn = $state(seed.bodyEn);
	let seoTitleEn = $state(seed.seoTitleEn);
	let seoDescriptionEn = $state(seed.seoDescriptionEn);
	let titleTh = $state(seed.titleTh);
	let excerptTh = $state(seed.excerptTh);
	let bodyTh = $state(seed.bodyTh);
	let seoTitleTh = $state(seed.seoTitleTh);
	let seoDescriptionTh = $state(seed.seoDescriptionTh);
	let slugInput = $state(seed.slugInput);
	let status = $state<ArticleRecord['status']>(seed.status);
	let coverMediaId = $state(seed.coverMediaId);
	let categoryId = $state(seed.categoryId);
	let tagIds = $state<string[]>(seed.tagIds);
	let publishedAtLocal = $state(seed.publishedAtLocal);
	let commentsMode = $state<CommentsMode>(seed.commentsMode);
	let loading = $state(false);
	let activeLocale = $state('en');

	// Tab dots: EN is required (title + body); TH is optional, so it is
	// only flagged when started but incomplete.
	const enState = $derived<LocaleTabState>(
		titleEn.trim() && bodyEn.trim() ? 'complete' : 'missing'
	);
	const thState = $derived<LocaleTabState>(
		!titleTh.trim() && !bodyTh.trim() ? 'empty' : titleTh.trim() && bodyTh.trim() ? 'complete' : 'missing'
	);
	$effect(() => {
		saving = loading;
	});

	// "Scheduled" means: status is published AND publishedAt is in the future.
	// Surface a small chip so the editor knows the article won't go live yet.
	const scheduledNotice = $derived.by(() => {
		if (status !== 'published' || !publishedAtLocal) return null;
		const t = new Date(publishedAtLocal).getTime();
		if (Number.isNaN(t) || t <= Date.now()) return null;
		return new Date(publishedAtLocal).toLocaleString();
	});

	const effectiveSubmitLabel = $derived(
		submitLabel ?? newArticleSubmitLabel(status, scheduledNotice !== null)
	);
	$effect(() => {
		resolvedSubmitLabel = effectiveSubmitLabel;
	});

	// Auto-derive slug preview from English title until the user types their own.
	let slugTouched = $state(Boolean(seed.slugInput));
	const derivedSlug = $derived(slugify(titleEn));
	const displayedSlug = $derived(slugTouched ? slugInput : derivedSlug);

	function onSlugInput(e: Event) {
		slugTouched = true;
		slugInput = (e.target as HTMLInputElement).value;
	}

	/**
	 * Soft SEO scoring per locale. Advisory only — never blocks save.
	 * Title sweet spot: 30–60 chars (Google truncates around 60).
	 * Description sweet spot: 70–160 chars.
	 * Returns one of "good" | "warn" | "empty" so the UI can color-code.
	 */
	type SeoVerdict = { tone: 'good' | 'warn' | 'empty'; message: string };
	function scoreTitle(value: string, fallback: string): SeoVerdict {
		const v = value || fallback;
		if (!v) return { tone: 'empty', message: m.cms_seo_title_empty() };
		const len = v.length;
		if (len < 30) return { tone: 'warn', message: m.cms_seo_title_short({ len: String(len) }) };
		if (len > 60) return { tone: 'warn', message: m.cms_seo_title_long({ len: String(len) }) };
		return { tone: 'good', message: m.cms_seo_title_good({ len: String(len) }) };
	}
	function scoreDescription(value: string, fallback: string): SeoVerdict {
		const v = value || fallback;
		if (!v) return { tone: 'empty', message: m.cms_seo_description_empty() };
		const len = v.length;
		if (len < 70)
			return { tone: 'warn', message: m.cms_seo_description_short({ len: String(len) }) };
		if (len > 160)
			return { tone: 'warn', message: m.cms_seo_description_long({ len: String(len) }) };
		return { tone: 'good', message: m.cms_seo_description_good({ len: String(len) }) };
	}
	const seoTitleEnScore = $derived(scoreTitle(seoTitleEn, titleEn));
	const seoDescEnScore = $derived(scoreDescription(seoDescriptionEn, excerptEn));
	const seoTitleThScore = $derived(scoreTitle(seoTitleTh, titleTh));
	const seoDescThScore = $derived(scoreDescription(seoDescriptionTh, excerptTh));

	function verdictClass(v: SeoVerdict): string {
		if (v.tone === 'good') return 'text-[color:var(--admin-success-text)]';
		if (v.tone === 'warn') return 'text-[color:var(--admin-attention-text)]';
		return 'text-muted-foreground';
	}

	const COMMENT_MODES: Array<{ value: CommentsMode; label: () => string }> = [
		{ value: 'inherit', label: m.admin_comments_mode_inherit },
		{ value: 'on', label: m.admin_comments_mode_on },
		{ value: 'off', label: m.admin_comments_mode_off },
	];

	const inputClass =
		'mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-base shadow-sm sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';

	// Autosave draft keys — scope per article ("new" for unsaved, id for existing).
	// On successful save we'll call the editor's `clearDraft()` so recovery
	// prompts don't reappear after the round-trip.
	const draftScope = $derived(existing?.id ?? 'new');
	let editorEn = $state<{ clearDraft: () => void } | null>(null);
	let editorTh = $state<{ clearDraft: () => void } | null>(null);

	// Dirty tracking drives both the SaveBar's visibility and the
	// navigate-away guard. Serialising the tracked fields (rather than
	// counting mutations) means typing a character and deleting it again
	// correctly reports clean — a mutation counter would report dirty
	// forever after the first keystroke, which trains people to click
	// through the prompt without reading it.
	const snapshot = () =>
		JSON.stringify([
			titleEn, excerptEn, bodyEn, seoTitleEn, seoDescriptionEn,
			titleTh, excerptTh, bodyTh, seoTitleTh, seoDescriptionTh,
			slugInput, status, coverMediaId, categoryId,
			[...tagIds].sort(), publishedAtLocal, commentsMode,
		]);

	const dirty = new DirtyState(snapshot());
	$effect(() => dirty.update(snapshot()));

	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());
</script>

{#snippet localeFields(locale: 'en' | 'th')}
	{@const en = locale === 'en'}
	<p class="type-help ink-subdued">
		{en ? m.cms_article_en_required_help() : m.cms_article_th_optional_help()}
	</p>
		{#if en}
			<label class="block">
				<span class="type-label">
					{m.cms_title_en()}<span class="text-destructive" aria-hidden="true">*</span>
				</span>
				<input name="title_en" bind:value={titleEn} required class={inputClass} />
			</label>
			<label class="block">
				<span class="type-label">{m.cms_excerpt()}</span>
				<input name="excerpt_en" bind:value={excerptEn} class={inputClass} />
			</label>
			<div class="block">
				<label for="body_en" class="type-label">{m.cms_body()}</label>
				<div class="mt-1">
					<MarkdownEditor
						bind:this={editorEn}
						bind:value={bodyEn}
						name="body_en"
						required
						rows={14}
						draftKey={`article:${draftScope}:body_en`}
					/>
				</div>
			</div>
		{:else}
			<label class="block">
				<span class="type-label">{m.cms_title_th()}</span>
				<input name="title_th" bind:value={titleTh} class={inputClass} />
			</label>
			<label class="block">
				<span class="type-label">{m.cms_excerpt()}</span>
				<input name="excerpt_th" bind:value={excerptTh} class={inputClass} />
			</label>
			<div class="block">
				<label for="body_th" class="type-label">{m.cms_body()}</label>
				<div class="mt-1">
					<MarkdownEditor
						bind:this={editorTh}
						bind:value={bodyTh}
						name="body_th"
						rows={14}
						draftKey={`article:${draftScope}:body_th`}
					/>
				</div>
			</div>
		{/if}

		<details class="rounded-[var(--admin-radius-control)] border border-border" open={en}>
			<summary class="type-label flex min-h-11 cursor-pointer items-center rounded-[var(--admin-radius-control)] px-3 hover:bg-muted md:min-h-9">
				{m.cms_seo_section()}
			</summary>
			<div class="space-y-3 border-t border-border p-3">
				{#if en}
					<label class="block">
						<span class="type-label">{m.cms_seo_title_label()}</span>
						<input name="seo_title_en" bind:value={seoTitleEn} placeholder={titleEn} class={inputClass} />
						<span class="mt-1 type-help block {verdictClass(seoTitleEnScore)}">{seoTitleEnScore.message}</span>
					</label>
					<label class="block">
						<span class="type-label">{m.cms_seo_description_label()}</span>
						<textarea
							name="seo_description_en"
							bind:value={seoDescriptionEn}
							rows="2"
							placeholder={excerptEn}
							class={inputClass}
						></textarea>
						<span class="mt-1 type-help block {verdictClass(seoDescEnScore)}">{seoDescEnScore.message}</span>
					</label>
				{:else}
					<label class="block">
						<span class="type-label">{m.cms_seo_title_label()}</span>
						<input name="seo_title_th" bind:value={seoTitleTh} placeholder={titleTh} class={inputClass} />
						<span class="mt-1 type-help block {verdictClass(seoTitleThScore)}">{seoTitleThScore.message}</span>
					</label>
					<label class="block">
						<span class="type-label">{m.cms_seo_description_label()}</span>
						<textarea
							name="seo_description_th"
							bind:value={seoDescriptionTh}
							rows="2"
							placeholder={excerptTh}
							class={inputClass}
						></textarea>
						<span class="mt-1 type-help block {verdictClass(seoDescThScore)}">{seoDescThScore.message}</span>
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
		// Mutes the navigate-away guard while the save is in flight.
		// Creating a new article ends in a 303 redirect to the editor;
		// without this, `beforeNavigate` fires during that redirect with
		// dirty still true, and the user is asked to confirm "losing"
		// changes they just successfully saved.
		dirty.beginSave();
		return async ({ update, result }) => {
			await update();
			loading = false;
			if (result.type === 'success' || result.type === 'redirect') {
				// The saved content is the new baseline — otherwise the
				// SaveBar keeps claiming "Unsaved changes" after a save on
				// the edit page, where the action returns without redirecting.
				dirty.commit(snapshot());
				// The edit page stays put after saving, so say it worked.
				// (Create redirects to the editor instead.)
				if (result.type === 'success') toast.success(m.admin_toast_saved());
				// Clear the localStorage drafts so the recovery banner
				// doesn't reappear with stale content.
				editorEn?.clearDraft();
				editorTh?.clearDraft();
			} else {
				// Validation failure: still dirty, guard re-armed.
				dirty.abortSave();
			}
		};
	}}
>
	{#if formState?.error}
		<div role="alert" class="mb-4 rounded-[var(--admin-radius-card)] border border-destructive/30 bg-destructive/10 p-3 type-body text-destructive">
			{formState.error}
		</div>
	{/if}

	<!--
		Main column: what the article says, per locale. Sidebar: its state
		(status, schedule, comments) and how it is organised (cover,
		category, tags, URL). Field names are unchanged, so the save action
		reads exactly the same POST body as before.
	-->
	<ResourceLayout>
		{#snippet main()}
			<Card title={m.admin_article_content()}>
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
					<!-- The card is titled Status already; the label stays for screen readers. -->
					<span class="sr-only">{m.col_status()}</span>
					<Select name="status" bind:value={status}>
						<option value="draft">{m.status_draft()}</option>
						<option value="published">{m.status_published()}</option>
						<option value="archived">{m.status_archived()}</option>
					</Select>
				</label>

				<label class="block">
					<span class="type-label">{m.cms_published_at()}</span>
					<input
						type="datetime-local"
						name="published_at_local"
						bind:value={publishedAtLocal}
						class={inputClass}
					/>
					<!-- The browser's UTC offset for this instant, so the server reads the
						zone-less value in the editor's zone rather than its own. -->
					<input type="hidden" name={TZ_OFFSET_FIELD} value={localInputOffset(publishedAtLocal)} />
					<span class="mt-1.5 block type-help ink-subdued">
						{m.cms_published_at_help()}
					</span>
					{#if scheduledNotice}
						<span
							class="mt-1.5 inline-flex items-center gap-1.5 type-help type-medium text-[color:var(--admin-info-text)]"
						>
							{m.cms_scheduled_for({ when: scheduledNotice })}
						</span>
					{/if}
				</label>

				<!-- v2.0c — per-article comments policy. Inherit defers to the
					site-wide setting in /admin/settings (defaults off). -->
				<fieldset>
					<legend class="type-label">{m.cms_article_comments_mode()}</legend>
					<div class="type-body mt-1.5 flex flex-wrap gap-x-4">
						{#each COMMENT_MODES as mode (mode.value)}
							<label class="inline-flex min-h-11 cursor-pointer items-center gap-2 md:min-h-8">
								<input
									type="radio"
									name="comments_mode"
									value={mode.value}
									checked={commentsMode === mode.value}
									onchange={() => (commentsMode = mode.value)}
									class="h-5 w-5 accent-primary sm:h-4 sm:w-4"
								/>
								<span>{mode.label()}</span>
							</label>
						{/each}
					</div>
					<span class="mt-1.5 block type-help ink-subdued">
						{m.cms_article_comments_mode_help()}
					</span>
				</fieldset>
			</Card>
		{/snippet}

		{#snippet aside()}
			<Card title={m.cms_cover_media()}>
				<MediaField
					name="cover_media_id"
					bind:value={coverMediaId}
					label={m.cms_cover_media()}
					help={m.admin_cover_media_help()}
				/>
			</Card>

			<Card title={m.admin_article_organisation()}>
				<label class="block">
					<span class="type-label">{m.cms_article_category()}</span>
					<Select name="category_id" bind:value={categoryId} class="mt-1">
						<option value="">{m.cms_article_category_none()}</option>
						{#each categories as cat (cat.id)}
							<option value={cat.id}>
								{cat.localizations.en?.name ?? cat.slug}
							</option>
						{/each}
					</Select>
				</label>

				<fieldset>
					<legend class="type-label">{m.cms_article_tags()}</legend>
					{#if tags.length === 0}
						<p class="type-help ink-subdued mt-1">{m.cms_article_tags_none()}</p>
					{:else}
						<div class="mt-1.5 flex flex-wrap gap-2">
							{#each tags as tag (tag.id)}
								<label
									class="inline-flex cursor-pointer items-center gap-1.5 type-body min-h-11 rounded-full border border-border bg-card px-3 hover:bg-muted md:min-h-8 has-[:checked]:border-primary/40 has-[:checked]:bg-muted"
								>
									<input
										type="checkbox"
										name="tag_ids"
										value={tag.id}
										bind:group={tagIds}
										class="h-4 w-4 accent-primary"
									/>
									<span>{tag.localizations.en?.name ?? tag.slug}</span>
								</label>
							{/each}
						</div>
					{/if}
				</fieldset>
			</Card>

			<Card title={m.admin_article_url()}>
				<label class="block">
					<span class="type-label">{m.cms_slug()}</span>
					<input
						name="slug"
						value={displayedSlug}
						oninput={onSlugInput}
						placeholder={derivedSlug}
						class={`${inputClass} font-mono`}
					/>
					<span class="mt-1.5 block type-help ink-subdued">
						{m.cms_slug_help()}
					</span>
				</label>
			</Card>

			{#if asideExtra}{@render asideExtra()}{/if}
		{/snippet}
	</ResourceLayout>

	<!--
		The save action used to sit at the very bottom of a 6050px page,
		with nothing sticky. SaveBar keeps it reachable from wherever the
		caret is; on a new article it is always visible (there is no
		"dirty" to wait for), and the page header carries the same Save.
	-->
	<SaveBar dirty={dirty.dirty} saving={loading} saveLabel={effectiveSubmitLabel} alwaysVisible={!existing} />
</form>
