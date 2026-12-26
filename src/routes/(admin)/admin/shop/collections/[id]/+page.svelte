<script lang="ts">
	/**
	 * Collection editor.
	 *
	 * Follows the product editor's idioms deliberately: one `?/save`
	 * form, DirtyState-driven SaveBar wired by `formId` so ⌘S works, and
	 * a navigate-away guard. The membership picker submits the complete
	 * desired set of product ids, which the server replaces wholesale.
	 */
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { Trash2 } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import { DirtyState, guardUnsavedChanges } from '$lib/components/admin';
	import {
		Badge,
		Banner,
		Card,
		CheckboxRow,
		FormField,
		List,
		Page,
		SaveBar,
		Section,
		Select,
		Stack,
		Textarea,
		TextInput
	} from '$lib/components/admin/kit';
	import SeoPanel from '$lib/components/admin/SeoPanel.svelte';
	import { getLocale } from '$lib/paraglide/runtime';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const collection = $derived(data.collection);

	// Seeded once from the loaded collection — re-seeding on prop
	// changes would clobber in-progress edits (same note as the product
	// editor / ArticleForm).
	const initialValues = () => ({
		titleEn: data.localizations['en']?.title ?? '',
		descEn: data.localizations['en']?.descriptionMarkdown ?? '',
		titleTh: data.localizations['th']?.title ?? '',
		descTh: data.localizations['th']?.descriptionMarkdown ?? '',
		// Search listing (0051). English also picks up the legacy
		// collection-level value it replaces; Thai never inherits it.
		seoTitleEn: data.localizations['en']?.seoTitle ?? data.collection.seoTitle ?? '',
		seoDescEn:
			data.localizations['en']?.seoDescription ?? data.collection.seoDescription ?? '',
		seoTitleTh: data.localizations['th']?.seoTitle ?? '',
		seoDescTh: data.localizations['th']?.seoDescription ?? '',
		slug: data.collection.slug,
		status: data.collection.status as string,
		memberIds: [...data.memberIds]
	});
	const seed = initialValues();

	let titleEn = $state(seed.titleEn);
	let descEn = $state(seed.descEn);
	let titleTh = $state(seed.titleTh);
	let descTh = $state(seed.descTh);
	let seoTitleEn = $state(seed.seoTitleEn);
	let seoDescEn = $state(seed.seoDescEn);
	let seoTitleTh = $state(seed.seoTitleTh);
	let seoDescTh = $state(seed.seoDescTh);
	let slug = $state(seed.slug);
	let status = $state(seed.status);
	let memberIds = $state(seed.memberIds);
	let saving = $state(false);

	const isMember = (id: string) => memberIds.includes(id);
	function toggleMember(id: string, on: boolean) {
		memberIds = on ? [...memberIds, id] : memberIds.filter((m) => m !== id);
	}

	const snapshot = () =>
		JSON.stringify([
			titleEn,
			descEn,
			titleTh,
			descTh,
			seoTitleEn,
			seoDescEn,
			seoTitleTh,
			seoDescTh,
			slug,
			status,
			[...memberIds].sort()
		]);
	const dirty = new DirtyState(snapshot());
	$effect(() => dirty.update(snapshot()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());

	function discard() {
		const fresh = initialValues();
		titleEn = fresh.titleEn;
		descEn = fresh.descEn;
		titleTh = fresh.titleTh;
		descTh = fresh.descTh;
		seoTitleEn = fresh.seoTitleEn;
		seoDescEn = fresh.seoDescEn;
		seoTitleTh = fresh.seoTitleTh;
		seoDescTh = fresh.seoDescTh;
		slug = fresh.slug;
		status = fresh.status;
		memberIds = fresh.memberIds;
		dirty.reset(snapshot());
	}

	// The header shows the title in the admin's language, like the
	// collections list does; English is the fallback.
	const headTitle = $derived(
		localizedTitle({ en: { title: titleEn }, th: { title: titleTh } }, getLocale()) ||
			collection.slug
	);
</script>

<svelte:head>
	<title>{headTitle} — {adminBrand()}</title>
</svelte:head>

<Page
	title={headTitle}
	description="/collections/{collection.slug}"
	width="wide"
	breadcrumbs={[
		{ label: m.shop_admin_collections(), href: resolve('/(admin)/admin/shop/collections') },
		{ label: headTitle }
	]}
>
	{#snippet titleMeta()}
		<Badge domain="product" status={collection.status} />
	{/snippet}

	<Stack gap="section">
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{:else if form?.success}
			<Banner tone="success">{form.message}</Banner>
		{/if}

		<form
			id="collection-save-form"
			method="POST"
			action="?/save"
			use:enhance={() => {
				saving = true;
				dirty.beginSave();
				return async ({ update, result }) => {
					await update({ reset: false });
					saving = false;
					if (result.type === 'success') {
						dirty.commit(snapshot());
					} else {
						dirty.abortSave();
					}
				};
			}}
		>
			<Stack gap="section">
				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2">
					<Card title={m.shop_admin_en_section()}>
						<Stack>
							<FormField
								label={m.shop_admin_collection_title()}
								help={m.shop_admin_title_en_help()}
								id="title_en"
								required
							>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										aria-describedby={a.describedBy}
										name="title_en"
										required
										maxlength={200}
										bind:value={titleEn}
										disabled={saving}
									/>
								{/snippet}
							</FormField>
							<FormField label={m.shop_admin_description()} id="description_en">
								{#snippet control(a)}
									<Textarea
										id={a.id}
										name="description_en"
										rows={5}
										bind:value={descEn}
										disabled={saving}
									/>
								{/snippet}
							</FormField>
						</Stack>
					</Card>

					<Card title={m.shop_admin_th_section()}>
						<Stack>
							<FormField label={m.shop_admin_collection_title()} id="title_th">
								{#snippet control(a)}
									<TextInput
										id={a.id}
										name="title_th"
										maxlength={200}
										bind:value={titleTh}
										disabled={saving}
									/>
								{/snippet}
							</FormField>
							<FormField label={m.shop_admin_description()} id="description_th">
								{#snippet control(a)}
									<Textarea
										id={a.id}
										name="description_th"
										rows={5}
										bind:value={descTh}
										disabled={saving}
									/>
								{/snippet}
							</FormField>
						</Stack>
					</Card>
				</div>

				<!-- Search engine listing (0051), per locale with a preview. -->
				<Card title={m.shop_seo_section()} description={m.shop_seo_section_help()} flush>
					<div class="grid lg:grid-cols-2">
						<Section title={m.shop_admin_en_section()}>
							<SeoPanel
								locale="en"
								bind:title={seoTitleEn}
								bind:description={seoDescEn}
								fallbackTitle={titleEn}
								fallbackDescriptionMarkdown={descEn}
								url={`${data.seoContext.origin}/en/collections/${slug || collection.slug}`}
								siteName={data.seoContext.siteName}
								titleTemplate={data.seoContext.titleTemplate}
								disabled={saving}
							/>
						</Section>
						<Section title={m.shop_admin_th_section()} class="lg:border-l lg:border-t-0">
							<SeoPanel
								locale="th"
								bind:title={seoTitleTh}
								bind:description={seoDescTh}
								fallbackTitle={titleTh || titleEn}
								fallbackDescriptionMarkdown={titleTh ? descTh : descEn}
								url={`${data.seoContext.origin}/th/collections/${slug || collection.slug}`}
								siteName={data.seoContext.siteName}
								titleTemplate={data.seoContext.titleTemplate}
								disabled={saving || !titleTh}
							/>
							{#if !titleTh}
								<p class="type-help ink-subdued">{m.shop_seo_th_needs_title()}</p>
							{/if}
						</Section>
					</div>
				</Card>

				<Card>
					<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
						<FormField label={m.shop_admin_slug()} help={m.admin_slug_shared_ascii()} id="slug">
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									name="slug"
									bind:value={slug}
									class="font-mono"
									disabled={saving}
								/>
							{/snippet}
						</FormField>
						<FormField label={m.cms_filter_status()} id="status">
							{#snippet control(a)}
								<Select id={a.id} name="status" bind:value={status} disabled={saving}>
									<option value="draft">{m.status_draft()}</option>
									<option value="active">{m.shop_admin_status_active()}</option>
									<option value="archived">{m.status_archived()}</option>
								</Select>
							{/snippet}
						</FormField>
					</div>
				</Card>

				<!--
					Membership. The checkboxes carry the form state; the hidden
					inputs are what actually submits, so a product that is a member
					but outside the loaded picker page is never silently dropped.
				-->
				<Card title="{m.shop_admin_col_products()} ({memberIds.length})">
					{#each memberIds as id (id)}
						<input type="hidden" name="productIds" value={id} />
					{/each}
					{#if data.allProducts.length > 0}
						<div class="max-h-96 overflow-y-auto px-2">
							{#each data.allProducts as p (p.id)}
								<CheckboxRow
									checked={isMember(p.id)}
									disabled={saving}
									onchange={(e) => toggleMember(p.id, e.currentTarget.checked)}
								>
									{#snippet label()}
										<span class="flex items-center gap-2">
											<span class="min-w-0 flex-1">{p.title}</span>
											{#if p.status !== 'active'}
												<Badge domain="product" status={p.status} />
											{/if}
										</span>
									{/snippet}
								</CheckboxRow>
							{/each}
						</div>
					{:else}
						<p class="type-help ink-subdued">{m.shop_admin_no_products_for_collection()}</p>
					{/if}
				</Card>
			</Stack>
		</form>

		<!-- Saved membership, as links out to each product editor. -->
		<Card title={m.admin_collection_members()} flush>
			{#if data.products.length === 0}
				<p class="type-body ink-subdued px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
					{m.admin_collection_members_empty()}
				</p>
			{:else}
				<List label={m.admin_collection_members()}>
					{#each data.products as p (p.id)}
						<li
							class="flex min-h-[var(--admin-row-h)] items-center gap-3 px-[var(--admin-space-card)] py-1"
						>
							<a
								href={resolve('/(admin)/admin/shop/products/[id]', { id: p.id })}
								class="type-label flex min-h-11 min-w-0 flex-1 items-center rounded-sm hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9"
							>
								<span class="truncate">{p.title}</span>
							</a>
							<Button
								type="button"
								variant="outline"
								size="sm"
								disabled={!isMember(p.id)}
								onclick={() => toggleMember(p.id, false)}
							>
								{m.admin_reg_remove()}
							</Button>
						</li>
					{/each}
				</List>
			{/if}
		</Card>

		<Card
			tone="critical"
			title={m.admin_collection_delete()}
			description={m.admin_collection_delete_help()}
		>
			<form
				method="POST"
				action="?/delete"
				use:enhance={({ cancel }) => {
					if (!confirm(m.admin_collection_delete_confirm({ title: headTitle }))) cancel();
				}}
			>
				<Button type="submit" variant="outline" class="text-destructive">
					<Trash2 aria-hidden="true" />
					{m.shop_admin_delete()}
				</Button>
			</form>
		</Card>
	</Stack>

	<!-- Sits outside the form, so the submit button targets it by id
	     (the ⌘S hook lives on that button). -->
	<SaveBar dirty={dirty.dirty} {saving} onDiscard={discard} formId="collection-save-form" />
</Page>
