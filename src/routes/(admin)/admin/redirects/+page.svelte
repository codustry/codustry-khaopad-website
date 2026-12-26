<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button, Input, Label } from '$lib/components/ui';
	import {
		Page,
		Card,
		Banner,
		Select,
		IndexTable,
		EmptyState,
		type Column,
		type IndexView,
		confirmAction
	} from '$lib/components/admin';
	import type { SubmitFunction } from '@sveltejs/kit';
	import { Download, Plus } from '@lucide/svelte';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type RedirectRow = PageData['redirects'][number];
	type NotFoundRow = PageData['notFound'][number];

	const ERRORS: Record<string, () => string> = {
		invalid_from: m.seo_redirect_error_invalid_from,
		reserved_from: m.seo_redirect_error_reserved_from,
		invalid_to: m.seo_redirect_error_invalid_to,
		same_path: m.seo_redirect_error_same_path,
		invalid_status: m.seo_redirect_error_invalid_status,
		too_many_rows: m.seo_redirect_error_too_many_rows,
		empty: m.seo_redirects_import_empty,
		too_large: m.seo_redirects_import_too_large
	};
	const errorText = (code: string | undefined) =>
		(code && ERRORS[code]?.()) || m.seo_redirect_error_generic();

	const SOURCES: Record<string, () => string> = {
		manual: m.seo_redirects_source_manual,
		auto: m.seo_redirects_source_auto,
		import: m.seo_redirects_source_import
	};

	// Form state. A 404 row's "Create redirect" link lands here with
	// ?from=, which opens the form prefilled.
	const formValues = $derived(
		form && 'from' in form ? form : null
	) as { from?: string; to?: string; statusCode?: number } | null;
	let addOpen = $state(false);
	let fromValue = $state('');
	let toValue = $state('');
	let statusValue = $state('301');
	$effect(() => {
		if (data.prefillFrom) {
			addOpen = true;
			fromValue = data.prefillFrom;
		}
	});
	$effect(() => {
		if (formValues) {
			addOpen = true;
			fromValue = formValues.from ?? '';
			toValue = formValues.to ?? '';
			statusValue = String(formValues.statusCode ?? 301);
		}
	});

	const views = $derived<IndexView[]>([
		{ label: m.seo_redirects_tab_redirects(), value: '', count: data.total },
		{ label: m.seo_redirects_tab_not_found(), value: 'not-found', count: data.notFound.length }
	]);

	const redirectColumns: Column<RedirectRow>[] = [
		{ key: 'from', header: m.seo_redirects_col_from(), cell: fromCell },
		{ key: 'status', header: m.seo_redirects_status(), cell: statusCell },
		{ key: 'source', header: m.seo_redirects_col_source(), cell: sourceCell },
		{ key: 'hits', header: m.seo_redirects_col_hits(), align: 'right', numeric: true, cell: hitsCell },
		{ key: 'actions', header: m.col_actions(), align: 'right', cell: deleteCell, mobile: 'end' }
	];

	const notFoundColumns: Column<NotFoundRow>[] = [
		{ key: 'path', header: m.seo_redirects_col_from(), cell: pathCell },
		{ key: 'hits', header: m.seo_redirects_col_hits(), align: 'right', numeric: true, cell: nfHitsCell },
		{ key: 'lastSeen', header: m.seo_redirects_col_last_seen(), cell: lastSeenCell },
		{ key: 'actions', header: m.col_actions(), align: 'right', cell: notFoundActions, mobile: 'end' }
	];

	// Styled confirm (not window.confirm) before a destructive submit.
	function confirmSubmit(title: string): SubmitFunction {
		return async ({ cancel }) => {
			const ok = await confirmAction({ title, confirmLabel: m.cms_delete(), tone: 'critical' });
			if (!ok) cancel();
		};
	}
</script>

{#snippet fromCell(r: RedirectRow)}
	<span class="block break-all font-mono text-xs">{r.fromPath}</span>
	<span class="block break-all font-mono text-xs text-muted-foreground">→ {r.toPath}</span>
{/snippet}

{#snippet statusCell(r: RedirectRow)}
	<span class="text-xs tabular-nums">{r.statusCode}</span>
{/snippet}

{#snippet sourceCell(r: RedirectRow)}
	<span class="text-xs text-muted-foreground">{SOURCES[r.source]?.() ?? r.source}</span>
{/snippet}

{#snippet hitsCell(r: RedirectRow)}
	<span class="text-xs">{m.seo_redirects_hits_count({ count: String(r.hits) })}</span>
{/snippet}

{#snippet deleteCell(r: RedirectRow)}
	<form
		method="POST"
		action="?/delete"
		use:enhance={confirmSubmit(m.seo_redirects_delete_confirm())}
		class="inline"
	>
		<input type="hidden" name="id" value={r.id} />
		<Button type="submit" variant="ghost" size="sm">{m.cms_delete()}</Button>
	</form>
{/snippet}

{#snippet pathCell(r: NotFoundRow)}
	<span class="block break-all font-mono text-xs">{r.path}</span>
{/snippet}

{#snippet nfHitsCell(r: NotFoundRow)}
	<span class="text-xs">{m.seo_redirects_hits_count({ count: String(r.hits) })}</span>
{/snippet}

{#snippet lastSeenCell(r: NotFoundRow)}
	<span class="text-xs text-muted-foreground">{r.lastSeen}</span>
{/snippet}

{#snippet notFoundActions(r: NotFoundRow)}
	<div class="flex items-center justify-end gap-1">
		<Button
			variant="outline"
			size="sm"
			href={`${resolve('/(admin)/admin/redirects')}?from=${encodeURIComponent(r.path)}`}
		>
			{m.seo_not_found_create()}
		</Button>
		<form method="POST" action="?/dismiss" use:enhance class="inline">
			<input type="hidden" name="path" value={r.path} />
			<Button type="submit" variant="ghost" size="sm">{m.seo_not_found_dismiss()}</Button>
		</form>
	</div>
{/snippet}

<svelte:head>
	<title>{m.cms_redirects()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="wide"
	title={m.cms_redirects()}
	description={m.seo_redirects_help()}
	primaryAction={{ label: m.seo_redirects_add(), icon: Plus, onSelect: () => (addOpen = !addOpen) }}
	secondaryActions={[
		{
			label: m.seo_redirects_export(),
			icon: Download,
			href: resolve('/(admin)/admin/redirects/export')
		}
	]}
>
	<div class="space-y-[var(--admin-space-section)]">
		{#if form && 'created' in form && form.created}
			<Banner tone="success">{m.seo_redirects_created({ path: form.created })}</Banner>
		{/if}
		{#if form && 'imported' in form}
			<Banner tone={form.rejected ? 'attention' : 'success'}>
				<p>{m.seo_redirects_import_done({ count: String(form.imported) })}</p>
				{#if form.rejected}
					<p class="mt-1">{m.seo_redirects_import_rejected({ count: String(form.rejected) })}</p>
					<ul class="mt-1 list-inside list-disc text-xs">
						{#each form.importErrors as e (e.line)}
							<li>{m.seo_redirects_import_line({ line: String(e.line), reason: errorText(e.error) })}</li>
						{/each}
					</ul>
				{/if}
			</Banner>
		{/if}
		{#if form && 'importError' in form}
			<Banner tone="critical">{errorText(form.importError)}</Banner>
		{/if}

		{#if addOpen}
			<Card title={m.seo_redirects_add()}>
				<form method="POST" action="?/create" use:enhance class="space-y-4">
					{#if form && 'error' in form && form.error}
						<p role="alert" class="text-sm text-destructive">{errorText(form.error)}</p>
					{/if}
					<div class="grid gap-4 md:grid-cols-[1fr_1fr_12rem]">
						<div class="space-y-2">
							<Label for="redirect-from">{m.seo_redirects_from()}</Label>
							<Input
								id="redirect-from"
								name="from"
								required
								maxlength={512}
								placeholder="/old-page"
								class="font-mono"
								bind:value={fromValue}
								aria-describedby="redirect-from-help"
							/>
							<p id="redirect-from-help" class="text-xs text-muted-foreground">
								{m.seo_redirects_from_help()}
							</p>
						</div>
						<div class="space-y-2">
							<Label for="redirect-to">{m.seo_redirects_to()}</Label>
							<Input
								id="redirect-to"
								name="to"
								required
								maxlength={1024}
								placeholder="/en/new-page"
								class="font-mono"
								bind:value={toValue}
								aria-describedby="redirect-to-help"
							/>
							<p id="redirect-to-help" class="text-xs text-muted-foreground">
								{m.seo_redirects_to_help()}
							</p>
						</div>
						<div class="space-y-2">
							<Label for="redirect-status">{m.seo_redirects_status()}</Label>
							<Select id="redirect-status" name="status" bind:value={statusValue}>
								<option value="301">{m.seo_redirects_status_301()}</option>
								<option value="302">{m.seo_redirects_status_302()}</option>
							</Select>
						</div>
					</div>
					<div class="flex justify-end">
						<Button type="submit">{m.seo_redirects_save()}</Button>
					</div>
				</form>
			</Card>
		{/if}

		{#if data.tab === 'not-found'}
			<p class="text-sm text-muted-foreground">{m.seo_not_found_help()}</p>
			<IndexTable
				caption={m.seo_redirects_tab_not_found()}
				columns={notFoundColumns}
				rows={data.notFound}
				getKey={(r) => r.path}
				{views}
				viewParam="tab"
				search={false}
			>
				{#snippet empty()}
					<EmptyState class="border-0" title={m.seo_redirects_tab_not_found()} description={m.seo_not_found_empty()} />
				{/snippet}
			</IndexTable>
		{:else}
			<IndexTable
				caption={m.cms_redirects()}
				columns={redirectColumns}
				rows={data.redirects}
				getKey={(r) => r.id}
				{views}
				viewParam="tab"
				searchPlaceholder={m.seo_redirects_search()}
				page={data.page}
				pageSize={data.pageSize}
				total={data.total}
			>
				{#snippet empty()}
					<EmptyState class="border-0" title={m.cms_redirects()} description={m.seo_redirects_empty()} />
				{/snippet}
			</IndexTable>

			<Card title={m.seo_redirects_import_title()} description={m.seo_redirects_import_help()}>
				<form
					method="POST"
					action="?/import"
					enctype="multipart/form-data"
					use:enhance
					class="flex flex-col gap-3 sm:flex-row sm:items-end"
				>
					<div class="min-w-0 flex-1 space-y-2">
						<Label for="redirect-csv">{m.seo_redirects_import_file()}</Label>
						<Input id="redirect-csv" name="file" type="file" accept=".csv,text/csv" required />
					</div>
					<Button type="submit" variant="outline">{m.seo_redirects_import_submit()}</Button>
				</form>
			</Card>
		{/if}
	</div>
</Page>
