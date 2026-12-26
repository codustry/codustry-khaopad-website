<script lang="ts">
	/**
	 * Search-engine listing for one locale: SEO title + meta description
	 * overrides with length guidance, and a search-result preview.
	 *
	 * The preview uses the storefront's own helpers (`applyTitleTemplate`,
	 * `metaDescriptionFromMarkdown`), so what it shows for an empty
	 * override is exactly what the page's <head> will carry: the title
	 * wrapped in the site template, the description as plain text cut on
	 * a word boundary (Thai-aware).
	 *
	 * Inputs post as `seo_title_<locale>` / `seo_description_<locale>`.
	 */
	import * as m from '$lib/paraglide/messages';
	import { applyTitleTemplate } from '$lib/seo/title-template';
	import {
		META_DESCRIPTION_MAX,
		SEO_TITLE_MAX,
		metaDescriptionFromMarkdown,
		truncateText
	} from '$lib/seo/text';

	let {
		locale,
		title = $bindable(''),
		description = $bindable(''),
		fallbackTitle,
		fallbackDescriptionMarkdown = '',
		url,
		siteName = '',
		titleTemplate = '',
		disabled = false,
		form
	}: {
		locale: 'en' | 'th';
		title?: string;
		description?: string;
		/** The resource's own title in this locale. */
		fallbackTitle: string;
		/** Markdown body the description falls back to. */
		fallbackDescriptionMarkdown?: string | null;
		/** Absolute public URL of the page in this locale. */
		url: string;
		siteName?: string;
		titleTemplate?: string;
		disabled?: boolean;
		/** Associate the inputs with a form by id (for inputs outside it). */
		form?: string;
	} = $props();

	type Verdict = { tone: 'good' | 'warn' | 'empty'; message: string };

	const titleLen = $derived([...title.trim()].length);
	const descLen = $derived([...description.trim()].length);

	const titleVerdict = $derived.by<Verdict>(() => {
		if (!titleLen) return { tone: 'empty', message: m.cms_seo_title_empty() };
		const len = String(titleLen);
		if (titleLen < 30) return { tone: 'warn', message: m.cms_seo_title_short({ len }) };
		if (titleLen > SEO_TITLE_MAX) return { tone: 'warn', message: m.cms_seo_title_long({ len }) };
		return { tone: 'good', message: m.cms_seo_title_good({ len }) };
	});
	const descVerdict = $derived.by<Verdict>(() => {
		if (!descLen) return { tone: 'empty', message: m.shop_seo_description_empty() };
		const len = String(descLen);
		if (descLen < 70) return { tone: 'warn', message: m.cms_seo_description_short({ len }) };
		if (descLen > 160) return { tone: 'warn', message: m.cms_seo_description_long({ len }) };
		return { tone: 'good', message: m.cms_seo_description_good({ len }) };
	});

	function toneClass(v: Verdict): string {
		if (v.tone === 'good') return 'text-[color:var(--admin-success-text)]';
		if (v.tone === 'warn') return 'text-[color:var(--admin-attention-text)]';
		return 'text-muted-foreground';
	}

	const previewTitle = $derived(
		truncateText(
			applyTitleTemplate(title.trim() || fallbackTitle || '—', {
				template: titleTemplate,
				siteName
			}),
			SEO_TITLE_MAX + 5,
			locale
		)
	);
	const previewDescription = $derived(
		description.trim()
			? truncateText(description, META_DESCRIPTION_MAX, locale)
			: (metaDescriptionFromMarkdown(fallbackDescriptionMarkdown, locale) ?? '')
	);
	const previewUrl = $derived.by(() => {
		try {
			const u = new URL(url);
			return [u.host, ...u.pathname.split('/').filter(Boolean)].join(' › ');
		} catch {
			return url;
		}
	});

	const inputClass =
		'mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-base shadow-sm sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1 disabled:opacity-60';
</script>

<div class="space-y-3">
	<label class="block">
		<span class="text-sm font-medium">{m.cms_seo_title_label()}</span>
		<input
			name={`seo_title_${locale}`}
			{form}
			bind:value={title}
			placeholder={fallbackTitle}
			maxlength={200}
			{disabled}
			aria-describedby={`seo-title-hint-${locale}`}
			class={inputClass}
		/>
		<span id={`seo-title-hint-${locale}`} class="mt-1 block text-[13px] {toneClass(titleVerdict)}">
			{titleVerdict.message}
		</span>
	</label>
	<label class="block">
		<span class="text-sm font-medium">{m.cms_seo_description_label()}</span>
		<textarea
			name={`seo_description_${locale}`}
			{form}
			bind:value={description}
			rows="3"
			maxlength={500}
			{disabled}
			aria-describedby={`seo-desc-hint-${locale}`}
			class={inputClass}
		></textarea>
		<span id={`seo-desc-hint-${locale}`} class="mt-1 block text-[13px] {toneClass(descVerdict)}">
			{descVerdict.message}
		</span>
	</label>

	<figure class="rounded-md border border-border bg-card p-3" lang={locale}>
		<figcaption class="mb-2 text-xs font-medium uppercase tracking-wide text-muted-foreground">
			{m.shop_seo_preview()}
		</figcaption>
		<p class="truncate text-xs text-muted-foreground">{previewUrl}</p>
		<p class="mt-0.5 text-base leading-snug text-[#1a0dab] break-words dark:text-[#8ab4f8]">
			{previewTitle}
		</p>
		{#if previewDescription}
			<p class="mt-1 text-sm leading-relaxed text-muted-foreground break-words">{previewDescription}</p>
		{:else}
			<p class="mt-1 text-sm italic text-muted-foreground">{m.shop_seo_preview_no_description()}</p>
		{/if}
	</figure>
</div>
