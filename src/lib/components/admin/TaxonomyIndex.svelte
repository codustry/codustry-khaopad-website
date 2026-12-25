<script lang="ts" module>
	export type TaxonomyItem = {
		id: string;
		slug: string;
		localizations: Partial<Record<'en' | 'th', { name?: string | null; description?: string | null }>>;
	};

	export type TaxonomyLabels = {
		title: string;
		help: string;
		newLabel: string;
		emptyText: string;
		deleteConfirm: string;
	};
</script>

<script lang="ts">
	/**
	 * Categories and tags: one index screen (SPEC §6.7).
	 *
	 * An IndexTable of name, slug and a row menu; create and edit open a
	 * modal with `LocaleTabs` (EN required, TH optional) instead of
	 * swapping a table row for an inline form. The forms post the same
	 * field names to the same `?/create`, `?/update` and `?/delete`
	 * actions as before.
	 */
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { slugify } from '$lib/utils';
	import { Button } from '$lib/components/ui';
	import { Pencil, Trash2 } from '@lucide/svelte';
	import Page from './Page.svelte';
	import IndexTable from './IndexTable.svelte';
	import ActionMenu, { type MenuAction } from './ActionMenu.svelte';
	import EmptyState from './EmptyState.svelte';
	import Banner from './Banner.svelte';
	import Modal from './Modal.svelte';
	import LocaleTabs, { type LocaleTabState } from './LocaleTabs.svelte';
	import { confirmAction } from './confirm.svelte';
	import { toast } from './toast.svelte';
	import type { Column } from './DataTable.svelte';

	let {
		items,
		canManage,
		withDescription = false,
		labels,
		form
	}: {
		items: TaxonomyItem[];
		canManage: boolean;
		/** Categories carry a per-locale description; tags do not. */
		withDescription?: boolean;
		labels: TaxonomyLabels;
		form: {
			error?: string;
			values?: Partial<Record<'nameEn' | 'nameTh' | 'descEn' | 'descTh' | 'slugInput', string>>;
		} | null;
	} = $props();

	const FORM_ID = 'taxonomy-form';

	const taxonomyTabs = [
		{ href: '/admin/categories', label: m.cms_categories },
		{ href: '/admin/tags', label: m.cms_tags }
	] as const;

	const nameOf = (item: TaxonomyItem) =>
		item.localizations.en?.name || item.localizations.th?.name || item.slug;

	let open = $state(false);
	let editing = $state<TaxonomyItem | null>(null);
	let saving = $state(false);
	let activeLocale = $state('en');

	let nameEn = $state('');
	let nameTh = $state('');
	let descEn = $state('');
	let descTh = $state('');
	let slug = $state('');

	const derivedSlug = $derived(slugify(slug || nameEn));
	const enState = $derived<LocaleTabState>(nameEn.trim() ? 'complete' : 'missing');
	const thState = $derived<LocaleTabState>(nameTh.trim() ? 'complete' : 'empty');

	function openFor(item: TaxonomyItem | null) {
		editing = item;
		nameEn = item?.localizations.en?.name ?? '';
		nameTh = item?.localizations.th?.name ?? '';
		descEn = item?.localizations.en?.description ?? '';
		descTh = item?.localizations.th?.description ?? '';
		slug = item?.slug ?? '';
		activeLocale = 'en';
		open = true;
	}

	let deleteForms: Record<string, HTMLFormElement | null> = $state({});

	async function remove(item: TaxonomyItem) {
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: nameOf(item) }),
			body: labels.deleteConfirm,
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) deleteForms[item.id]?.requestSubmit();
	}

	function rowActions(item: TaxonomyItem): MenuAction[] {
		return [
			{ label: m.cms_edit(), onSelect: () => openFor(item), icon: Pencil },
			{ label: m.cms_delete(), onSelect: () => remove(item), icon: Trash2, tone: 'critical' }
		];
	}

	const columns = $derived<Column<TaxonomyItem>[]>([
		{ key: 'name', header: m.admin_col_name(), cell: nameCell },
		{ key: 'slug', header: m.cms_slug(), cell: slugCell },
		...(canManage
			? [
					{
						key: 'actions',
						header: m.col_actions(),
						align: 'right' as const,
						cell: actionsCell,
						mobile: 'end' as const
					}
				]
			: [])
	]);

	const inputClass =
		'mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-base shadow-sm sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';
</script>

{#snippet nameCell(item: TaxonomyItem)}
	<span class="block font-medium">{item.localizations.en?.name || '—'}</span>
	{#if item.localizations.th?.name}
		<span class="block text-xs text-muted-foreground">{item.localizations.th.name}</span>
	{/if}
{/snippet}

{#snippet slugCell(item: TaxonomyItem)}
	<span class="font-mono text-xs text-muted-foreground">{item.slug}</span>
{/snippet}

{#snippet actionsCell(item: TaxonomyItem)}
	<ActionMenu
		items={rowActions(item)}
		label={m.admin_row_actions({ name: nameOf(item) })}
		iconOnly
		variant="ghost"
		size="sm"
	/>
{/snippet}

{#each items as item (item.id)}
	<form
		bind:this={deleteForms[item.id]}
		method="POST"
		action="?/delete"
		class="hidden"
		use:enhance={() =>
			async ({ result, update }) => {
				await update();
				if (result.type === 'success') toast.success(m.admin_toast_deleted({ name: nameOf(item) }));
			}}
	>
		<input type="hidden" name="id" value={item.id} />
	</form>
{/each}

<Page
	width="wide"
	title={labels.title}
	description={labels.help}
	primaryAction={canManage ? { label: labels.newLabel, onSelect: () => openFor(null) } : undefined}
>
	<!--
		Categories and tags are one nav entry ("Categories & tags"); these
		tabs switch between the two routes, which both stay addressable.
	-->
	<nav class="mb-4 flex gap-1 border-b border-border" aria-label={m.admin_nav_categories_tags()}>
		{#each taxonomyTabs as tab (tab.href)}
			{@const current = page.url.pathname === tab.href}
			<a
				href={resolve(tab.href)}
				class="-mb-px inline-flex min-h-11 items-center border-b-2 px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {current
					? 'border-primary font-medium text-foreground'
					: 'border-transparent text-muted-foreground hover:text-foreground'}"
				aria-current={current ? 'page' : undefined}>{tab.label()}</a
			>
		{/each}
	</nav>

	{#if form?.error && !open}
		<Banner tone="critical" class="mb-4">{form.error}</Banner>
	{/if}

	<IndexTable
		caption={labels.title}
		{columns}
		rows={items}
		getKey={(i) => i.id}
		searchPlaceholder={m.admin_search_named({ what: labels.title })}
	>
		{#snippet empty()}
			<EmptyState class="border-0" title={labels.title} description={labels.emptyText}>
				{#snippet action()}
					{#if canManage}
						<Button type="button" onclick={() => openFor(null)}>{labels.newLabel}</Button>
					{/if}
				{/snippet}
			</EmptyState>
		{/snippet}
	</IndexTable>
</Page>

<Modal
	bind:open
	title={editing ? m.admin_edit_named({ name: nameOf(editing) }) : labels.newLabel}
>
	<form
		id={FORM_ID}
		method="POST"
		action={editing ? '?/update' : '?/create'}
		class="space-y-4"
		use:enhance={() => {
			saving = true;
			return async ({ result, update }) => {
				// Keep the typed values on failure: reset only on success.
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') {
					open = false;
					toast.success(m.admin_toast_saved());
				}
			};
		}}
	>
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{/if}
		{#if editing}
			<input type="hidden" name="id" value={editing.id} />
		{/if}
		<LocaleTabs
			locales={[
				{ code: 'en', label: m.admin_article_content_en(), state: enState },
				{ code: 'th', label: m.admin_article_content_th(), state: thState }
			]}
			bind:active={activeLocale}
		>
			{#snippet panel(code)}
				{#if code === 'en'}
					<label class="block">
						<span class="text-sm font-medium">
							{m.cms_name_en()}<span class="text-destructive" aria-hidden="true">*</span>
						</span>
						<input name="name_en" bind:value={nameEn} required class={inputClass} />
					</label>
					{#if withDescription}
						<label class="block">
							<span class="text-sm font-medium">{m.cms_description_en()}</span>
							<input name="description_en" bind:value={descEn} class={inputClass} />
						</label>
					{/if}
				{:else}
					<label class="block">
						<span class="text-sm font-medium">{m.cms_name_th()}</span>
						<input name="name_th" bind:value={nameTh} class={inputClass} />
					</label>
					{#if withDescription}
						<label class="block">
							<span class="text-sm font-medium">{m.cms_description_th()}</span>
							<input name="description_th" bind:value={descTh} class={inputClass} />
						</label>
					{/if}
				{/if}
			{/snippet}
		</LocaleTabs>
		<label class="block">
			<span class="text-sm font-medium">{m.cms_slug()}</span>
			<input
				name="slug"
				bind:value={slug}
				placeholder={derivedSlug}
				class={`${inputClass} font-mono`}
			/>
			<span class="mt-1.5 block text-[13px] leading-[18px] text-muted-foreground">
				{m.cms_slug_help()}
			</span>
		</label>
	</form>

	{#snippet footer()}
		<Button type="button" variant="outline" onclick={() => (open = false)}>{m.cms_cancel()}</Button>
		<Button type="submit" form={FORM_ID} disabled={saving}>
			{saving ? m.cms_saving() : editing ? m.cms_save() : m.cms_create()}
		</Button>
	{/snippet}
</Modal>
