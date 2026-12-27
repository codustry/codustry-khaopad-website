<script lang="ts">
	/**
	 * Search synonyms (SPEC §6.7 index pattern): an IndexTable of groups,
	 * create/edit in a modal, delete from the row menu. The "Try a search"
	 * card runs the storefront's own `expandQuery` on the loaded groups,
	 * so the preview cannot drift from what shoppers get.
	 */
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Pencil, Trash2 } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button } from '$lib/components/ui';
	import Page from '$lib/components/admin/Page.svelte';
	import IndexTable from '$lib/components/admin/IndexTable.svelte';
	import ActionMenu, { type MenuAction } from '$lib/components/admin/ActionMenu.svelte';
	import EmptyState from '$lib/components/admin/EmptyState.svelte';
	import Banner from '$lib/components/admin/Banner.svelte';
	import Modal from '$lib/components/admin/Modal.svelte';
	import { confirmAction } from '$lib/components/admin/confirm.svelte';
	import { toast } from '$lib/components/admin/toast.svelte';
	import type { Column } from '$lib/components/admin/DataTable.svelte';
	import { expandQuery, parseSynonymTerms } from '$lib/search/synonyms';
	import type { ActionData, PageData } from './$types';

	type Group = PageData['groups'][number];

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const FORM_ID = 'synonym-form';

	let open = $state(false);
	let editing = $state<Group | null>(null);
	let saving = $state(false);
	let terms = $state('');
	let tryQuery = $state('');

	const parsed = $derived(parseSynonymTerms(terms));
	const groupTerms = $derived(data.groups.map((g) => g.terms));
	const preview = $derived(tryQuery.trim() ? expandQuery(tryQuery, groupTerms).slice(1) : []);

	const nameOf = (g: Group) => g.terms.slice(0, 3).join(', ');

	function errorText(f: ActionData): string | null {
		if (!f || !('error' in f) || !f.error) return null;
		const code = 'code' in f ? f.code : undefined;
		if (code === 'too_few_terms') return m.admin_synonyms_error_too_few();
		if (code === 'too_many_groups') return m.admin_synonyms_error_too_many();
		if (code === 'not_found') return m.admin_synonyms_error_not_found();
		return f.error;
	}
	const formError = $derived(errorText(form));

	function openFor(group: Group | null) {
		editing = group;
		terms = group ? group.terms.join(', ') : '';
		open = true;
	}

	let deleteForms: Record<string, HTMLFormElement | null> = $state({});

	async function remove(group: Group) {
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: nameOf(group) }),
			body: m.admin_synonyms_delete_confirm(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) deleteForms[group.id]?.requestSubmit();
	}

	function rowActions(group: Group): MenuAction[] {
		return [
			{ label: m.cms_edit(), onSelect: () => openFor(group), icon: Pencil },
			{ label: m.cms_delete(), onSelect: () => remove(group), icon: Trash2, tone: 'critical' }
		];
	}

	const columns = $derived<Column<Group>[]>([
		{ key: 'terms', header: m.admin_synonyms_col_terms(), cell: termsCell },
		{
			key: 'count',
			header: m.admin_synonyms_col_count(),
			numeric: true,
			align: 'right',
			cell: countCell,
			mobile: 'hidden'
		},
		{
			key: 'actions',
			header: m.col_actions(),
			align: 'right',
			cell: actionsCell,
			mobile: 'end'
		}
	]);

	const inputClass =
		'mt-1 w-full rounded-md border border-input bg-card px-3 py-2 text-base shadow-sm sm:text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1';
</script>

<svelte:head>
	<title>{m.admin_synonyms_title()} — {adminBrand()}</title>
</svelte:head>

{#snippet termsCell(group: Group)}
	<span class="flex flex-wrap gap-1.5">
		{#each group.terms as term (term)}
			<span class="rounded-md border border-border bg-muted px-2 py-0.5 text-sm">{term}</span>
		{/each}
	</span>
{/snippet}

{#snippet countCell(group: Group)}
	<span class="text-sm text-muted-foreground">{group.terms.length}</span>
{/snippet}

{#snippet actionsCell(group: Group)}
	<ActionMenu
		items={rowActions(group)}
		label={m.admin_row_actions({ name: nameOf(group) })}
		iconOnly
		variant="ghost"
		size="sm"
	/>
{/snippet}

{#each data.groups as group (group.id)}
	<form
		bind:this={deleteForms[group.id]}
		method="POST"
		action="?/delete"
		class="hidden"
		use:enhance={() =>
			async ({ result, update }) => {
				await update();
				if (result.type === 'success')
					toast.success(m.admin_toast_deleted({ name: nameOf(group) }));
			}}
	>
		<input type="hidden" name="id" value={group.id} />
	</form>
{/each}

<Page
	width="narrow"
	title={m.admin_synonyms_title()}
	description={m.admin_synonyms_help()}
	backHref={resolve('/(admin)/admin/settings')}
	backLabel={m.cms_settings()}
	primaryAction={data.platformReady
		? { label: m.admin_synonyms_new(), onSelect: () => openFor(null) }
		: undefined}
>
	{#if !data.platformReady}
		<Banner tone="attention" class="mb-4">{m.admin_synonyms_no_db()}</Banner>
	{/if}
	{#if formError && !open}
		<Banner tone="critical" class="mb-4">{formError}</Banner>
	{/if}

	<section
		class="mb-6 rounded-lg border border-border bg-card p-4"
		aria-labelledby="synonym-preview-heading"
	>
		<h2 id="synonym-preview-heading" class="text-sm font-semibold">
			{m.admin_synonyms_preview()}
		</h2>
		<p class="mt-0.5 text-sm text-muted-foreground">{m.admin_synonyms_preview_help()}</p>
		<label class="mt-3 block">
			<span class="sr-only">{m.admin_synonyms_preview()}</span>
			<input
				type="search"
				bind:value={tryQuery}
				placeholder={m.admin_synonyms_preview_placeholder()}
				class={inputClass}
			/>
		</label>
		{#if tryQuery.trim()}
			<p class="mt-3 text-sm" aria-live="polite">
				{#if preview.length}
					<span class="text-muted-foreground">{m.admin_synonyms_preview_also()}</span>
					{#each preview as variant (variant)}
						<span
							class="ml-1.5 inline-block rounded-md border border-border bg-muted px-2 py-0.5"
							>{variant}</span
						>
					{/each}
				{:else}
					<span class="text-muted-foreground">{m.admin_synonyms_preview_none()}</span>
				{/if}
			</p>
		{/if}
	</section>

	<IndexTable
		caption={m.admin_synonyms_title()}
		{columns}
		rows={data.groups}
		getKey={(g) => g.id}
		search={false}
	>
		{#snippet empty()}
			<EmptyState
				class="border-0"
				title={m.admin_synonyms_title()}
				description={m.admin_synonyms_empty()}
			>
				{#snippet action()}
					{#if data.platformReady}
						<Button type="button" onclick={() => openFor(null)}>{m.admin_synonyms_new()}</Button>
					{/if}
				{/snippet}
			</EmptyState>
		{/snippet}
	</IndexTable>
</Page>

<Modal
	bind:open
	title={editing ? m.admin_edit_named({ name: nameOf(editing) }) : m.admin_synonyms_new()}
>
	<form
		id={FORM_ID}
		method="POST"
		action={editing ? '?/update' : '?/create'}
		class="space-y-4"
		use:enhance={() => {
			saving = true;
			return async ({ result, update }) => {
				// Keep the typed terms on failure: reset only on success.
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') {
					open = false;
					toast.success(m.admin_toast_saved());
				}
			};
		}}
	>
		{#if formError}
			<Banner tone="critical">{formError}</Banner>
		{/if}
		{#if editing}
			<input type="hidden" name="id" value={editing.id} />
		{/if}
		<label class="block">
			<span class="text-sm font-medium">
				{m.admin_synonyms_terms()}<span class="text-destructive" aria-hidden="true">*</span>
			</span>
			<textarea
				name="terms"
				bind:value={terms}
				rows="3"
				required
				aria-describedby="synonym-terms-help"
				class={inputClass}
			></textarea>
			<span id="synonym-terms-help" class="mt-1.5 block text-sm text-muted-foreground">
				{m.admin_synonyms_terms_help()}
			</span>
		</label>
		{#if parsed.length}
			<div class="flex flex-wrap gap-1.5" aria-hidden="true">
				{#each parsed as term (term)}
					<span class="rounded-md border border-border bg-muted px-2 py-0.5 text-sm">{term}</span>
				{/each}
			</div>
		{/if}
	</form>

	{#snippet footer()}
		<Button type="button" variant="outline" onclick={() => (open = false)}>{m.cms_cancel()}</Button>
		<Button type="submit" form={FORM_ID} disabled={saving || parsed.length < 2}>
			{saving ? m.cms_saving() : editing ? m.cms_save() : m.cms_create()}
		</Button>
	{/snippet}
</Modal>
