<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { Download, PackageCheck, RefreshCw } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		IndexTable,
		EmptyState,
		Banner,
		Card,
		Thumbnail,
		toast,
		submitAction,
		type Column
	} from '$lib/components/admin';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatMoney, formatDateTime } from '$lib/i18n/format';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	type Row = PageData['staged'][number];

	const locale = getLocale();
	let selected = $state<string[]>([]);
	let importing = $state(false);
	let lastQueued = $state<number | null>(null);

	$effect(() => {
		const keys = new Set(data.staged.map((r) => r.externalId));
		const kept = selected.filter((k) => keys.has(k));
		if (kept.length !== selected.length) selected = kept;
	});

	const jobsBusy = $derived(data.jobs.some((j) => j.status === 'queued' || j.status === 'running'));
	// While imports are running, refresh every few seconds.
	$effect(() => {
		if (!jobsBusy) return;
		const t = setInterval(() => invalidateAll(), 4000);
		return () => clearInterval(t);
	});

	async function importSelected() {
		if (selected.length === 0 || importing) return;
		importing = true;
		const count = selected.length;
		const res = await submitAction('?/import', { ids: selected });
		importing = false;
		if (res.type === 'success') {
			lastQueued = count;
			selected = [];
			toast.success(m.psync_import_queued({ count: String(count) }));
			await invalidateAll();
		} else {
			toast.error(m.psync_error_other({ message: res.type === 'failure' ? String(res.data?.error ?? '') : '' }));
		}
	}

	const nameTh = (r: Row) => (locale === 'th' && r.nameTh ? r.nameTh : r.name);
	const price = (r: Row) => (r.priceSatang === null ? '—' : formatMoney(r.priceSatang, locale));
	const errorText = (r: Row) =>
		r.errorCode === 'SKU_CONFLICT'
			? m.psync_error_SKU_CONFLICT()
			: r.errorCode === 'SKU_TAKEN'
				? m.psync_error_SKU_TAKEN()
				: r.error
					? m.psync_error_other({ message: r.error })
					: null;
	const jobLabel = (s: string) =>
		s === 'succeeded'
			? m.psync_job_succeeded()
			: s === 'running'
				? m.psync_job_running()
				: s === 'queued'
					? m.psync_job_queued()
					: m.psync_job_failed();

	const columns: Column<Row>[] = [
		{ key: 'product', header: m.psync_col_product(), cell: productCell },
		{ key: 'sku', header: m.psync_col_sku(), cell: skuCell, class: 'hidden md:table-cell' },
		{ key: 'price', header: m.psync_col_price(), align: 'right', numeric: true, cell: priceCell },
		{ key: 'category', header: m.psync_col_category(), cell: categoryCell, class: 'hidden lg:table-cell' },
		{ key: 'status', header: m.psync_col_status(), cell: statusCell }
	];
</script>

{#snippet thumb(r: Row)}
	<Thumbnail src={r.imageUrl} />
{/snippet}

{#snippet productCell(r: Row)}
	<span class="block max-w-[22rem] truncate" lang={locale === 'th' && r.nameTh ? 'th' : undefined}>{nameTh(r)}</span>
	<span class="block max-w-[22rem] truncate text-xs font-normal text-muted-foreground">
		{[r.brand, r.variants > 1 ? m.psync_variants_count({ count: String(r.variants) }) : null]
			.filter(Boolean)
			.join(' · ')}
	</span>
{/snippet}

{#snippet skuCell(r: Row)}
	<span class="font-mono text-xs">{r.skus.slice(0, 3).join(', ')}{r.skus.length > 3 ? '…' : ''}</span>
{/snippet}

{#snippet priceCell(r: Row)}
	<span class="tabular-nums">{price(r)}</span>
{/snippet}

{#snippet categoryCell(r: Row)}
	<span class="text-sm text-muted-foreground">{r.category ?? '—'}</span>
{/snippet}

{#snippet statusCell(r: Row)}
	{@const err = errorText(r)}
	{#if err}
		<span class="text-xs font-medium text-[color:var(--admin-critical-text)]">{err}</span>
	{:else if r.deletedInKhaoPad}
		<span class="text-xs text-muted-foreground">{m.psync_deleted_here()}</span>
	{:else}
		<span class="text-xs text-muted-foreground">{r.sellOnline ? m.psync_selling() : m.psync_not_selling()}</span>
	{/if}
{/snippet}

{#snippet mobileCard(r: Row)}
	{@const err = errorText(r)}
	<div class="min-w-0 flex-1">
		<p class="truncate text-sm font-medium" lang={locale === 'th' && r.nameTh ? 'th' : undefined}>{nameTh(r)}</p>
		<p class="truncate font-mono text-xs text-muted-foreground">{r.skus.join(', ')}</p>
		<p class="text-xs text-muted-foreground">
			<span class="tabular-nums">{price(r)}</span>
			{#if r.category}· {r.category}{/if}
		</p>
		{#if err}<p class="text-xs font-medium text-[color:var(--admin-critical-text)]">{err}</p>{/if}
	</div>
{/snippet}

<svelte:head>
	<title>{m.psync_import_title()} — {m.shop_admin_products()} — {adminBrand()}</title>
</svelte:head>

<Page
	title={m.psync_import_title()}
	width="wide"
	backHref={resolve('/(admin)/admin/shop/products')}
	backLabel={m.shop_admin_products()}
>
	<div class="space-y-[var(--admin-space-section)]">
		{#if !data.enabled}
			<Banner tone="attention">{m.psync_sync_off()}</Banner>
		{:else}
			<p class="max-w-3xl text-sm text-muted-foreground">{m.psync_import_intro()}</p>

			<details class="max-w-3xl rounded-[var(--admin-radius-card,0.75rem)] border border-border bg-card px-4 py-3 text-sm">
				<summary class="cursor-pointer font-medium">{m.psync_preview()}</summary>
				<p class="mt-2 text-muted-foreground">{m.psync_preview_help()}</p>
			</details>

			{#if data.jobs.length > 0}
				<Card title={m.psync_import_progress_title()}>
					{#if lastQueued}
						<p class="text-sm" aria-live="polite">{m.psync_import_queued({ count: String(lastQueued) })}</p>
					{/if}
					<ul class="divide-y divide-border text-sm">
						{#each data.jobs as job (job.id)}
							<li class="flex flex-wrap items-center justify-between gap-2 py-2">
								<span class="text-muted-foreground">{formatDateTime(job.createdAt, locale)}</span>
								<span>
									{#if job.result}
										{m.psync_job_summary({
											created: String(job.result.created ?? 0),
											linked: String(job.result.linked ?? 0),
											skipped: String(job.result.skipped ?? 0),
											errors: String(job.result.errors ?? 0)
										})}
									{/if}
								</span>
								<span class="text-xs font-medium">{jobLabel(job.status)}</span>
							</li>
						{/each}
					</ul>
					<div>
						<Button variant="outline" size="sm" onclick={() => invalidateAll()}>
							<RefreshCw aria-hidden="true" />
							{m.psync_refresh()}
						</Button>
					</div>
				</Card>
			{/if}

			<IndexTable
				caption={m.psync_import_title()}
				{columns}
				rows={data.staged}
				getKey={(r) => r.externalId}
				rowLabel={(r) => nameTh(r)}
				thumbnail={thumb}
				mobileRow={mobileCard}
				searchParam="q"
				searchPlaceholder={m.psync_import_search()}
				selectable
				{selected}
				onSelectionChange={(keys) => (selected = keys)}
			>
				{#snippet bulkActions()}
					<Button size="sm" onclick={importSelected} disabled={importing}>
						<Download aria-hidden="true" />
						{m.psync_import_selected({ count: String(selected.length) })}
					</Button>
				{/snippet}
				{#snippet empty()}
					<EmptyState
						icon={PackageCheck}
						title={data.q ? m.psync_import_empty_search() : m.psync_import_empty()}
					/>
				{/snippet}
			</IndexTable>
		{/if}
	</div>
</Page>
