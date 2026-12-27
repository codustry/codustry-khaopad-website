<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import { Card } from '$lib/components/admin';
	import SeoPanel from '$lib/components/admin/SeoPanel.svelte';
	import { Input, Label } from '$lib/components/ui';
	import ProductForm, { type ProductFormState } from '../ProductForm.svelte';
	import ProductSyncCard from '../ProductSyncCard.svelte';
	import type { PageData } from './$types';

	let { data, form }: { data: PageData; form: ProductFormState } = $props();

	const enTitle = $derived(
		localizedTitle(data.product.localizations, getLocale()) ?? data.product.slug
	);

	// Search listing (0051). English also picks up the legacy product-level
	// value it replaces; Thai never inherits it. Kept here and handed to
	// ProductForm's `seo` slot, which includes it in the unsaved-changes
	// snapshot through `extraSnapshot`.
	function seoSeed() {
		const p = data.product;
		return {
			titleEn: p.localizations['en']?.seoTitle ?? p.seoTitle ?? '',
			descEn: p.localizations['en']?.seoDescription ?? p.seoDescription ?? '',
			titleTh: p.localizations['th']?.seoTitle ?? '',
			descTh: p.localizations['th']?.seoDescription ?? '',
			noindex: p.noindex,
			slug: p.slug
		};
	}
	let seoFields = $state(seoSeed());
</script>

<svelte:head>
	<title>{enTitle} — {m.shop_admin_products()} — {adminBrand()}</title>
</svelte:head>

<!--
	Keyed by id: moving to another product (record arrows, search) must
	re-seed the form rather than keep the previous product's edits.
-->
{#key data.product.id}
	<ProductForm
		mode="edit"
		product={data.product}
		collections={data.collections}
		collectionIds={data.collectionIds}
		vendors={data.vendors}
		productTypes={data.productTypes}
		bundleCandidates={data.bundleCandidates}
		stockOwner={data.stockOwner}
		sync={data.sync.linked ? data.sync : null}
		gallery={data.gallery}
		variantExtras={data.variantExtras}
		formState={form}
		extraSnapshot={() => JSON.stringify(seoFields)}
		onDiscard={() => (seoFields = seoSeed())}
	>
		{#snippet syncCard()}
			{#if data.sync.linked}<ProductSyncCard sync={data.sync} />{/if}
		{/snippet}
		{#snippet seo(ctx)}
			<Card title={m.shop_seo_section()} description={m.shop_seo_section_help()}>
				<input type="hidden" name="seo_present" value="1" />
				<div class="mb-6 max-w-xl space-y-2">
					<Label for="slug">{m.shop_admin_slug()}</Label>
					<Input
						id="slug"
						name="slug"
						maxlength={200}
						class="font-mono"
						bind:value={seoFields.slug}
						disabled={ctx.saving}
						aria-describedby="slug-help"
					/>
					<p id="slug-help" class="text-xs text-muted-foreground">
						{m.seo_slug_rename_help()}
					</p>
				</div>
				<div class="grid gap-6 lg:grid-cols-2">
					<div class="min-w-0 space-y-2">
						<h3 class="text-sm font-medium">{m.shop_admin_en_section()}</h3>
						<SeoPanel
							locale="en"
							bind:title={seoFields.titleEn}
							bind:description={seoFields.descEn}
							fallbackTitle={ctx.titleEn}
							fallbackDescriptionMarkdown={ctx.descEn}
							url={`${data.seoContext.origin}/en/products/${data.product.slug}`}
							siteName={data.seoContext.siteName}
							titleTemplate={data.seoContext.titleTemplate}
							disabled={ctx.saving}
						/>
					</div>
					<div class="min-w-0 space-y-2">
						<h3 class="text-sm font-medium">{m.shop_admin_th_section()}</h3>
						<SeoPanel
							locale="th"
							bind:title={seoFields.titleTh}
							bind:description={seoFields.descTh}
							fallbackTitle={ctx.titleTh || ctx.titleEn}
							fallbackDescriptionMarkdown={ctx.titleTh ? ctx.descTh : ctx.descEn}
							url={`${data.seoContext.origin}/th/products/${data.product.slug}`}
							siteName={data.seoContext.siteName}
							titleTemplate={data.seoContext.titleTemplate}
							disabled={ctx.saving || !ctx.titleTh}
						/>
						{#if !ctx.titleTh}
							<p class="text-sm text-muted-foreground">{m.shop_seo_th_needs_title()}</p>
						{/if}
					</div>
				</div>
				<label class="flex items-start gap-2 text-sm">
					<input
						type="checkbox"
						name="noindex"
						bind:checked={seoFields.noindex}
						disabled={ctx.saving}
						class="mt-0.5 h-5 w-5 shrink-0 rounded border-input accent-primary sm:h-4 sm:w-4"
						aria-describedby="noindex-help"
					/>
					<span>
						<span class="font-medium">{m.shop_seo_noindex()}</span>
						<span id="noindex-help" class="block text-[13px] leading-[18px] text-muted-foreground">
							{m.shop_seo_noindex_help()}
						</span>
					</span>
				</label>
			</Card>
		{/snippet}
	</ProductForm>
{/key}
