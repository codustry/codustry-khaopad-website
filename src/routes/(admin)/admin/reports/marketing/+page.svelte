<script lang="ts">
	import { Download } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import {
		Page,
		IndexTable,
		MetricTile,
		EmptyState,
		type Column,
		type IndexView
	} from '$lib/components/admin';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type Row = PageData['report']['rows'][number];
	const report = $derived(data.report);

	const CHANNEL_LABELS: Record<string, () => string> = {
		direct: m.shop_mkt_channel_direct,
		organic_search: m.shop_mkt_channel_organic_search,
		paid_search: m.shop_mkt_channel_paid_search,
		social: m.shop_mkt_channel_social,
		paid_social: m.shop_mkt_channel_paid_social,
		email: m.shop_mkt_channel_email,
		affiliate: m.shop_mkt_channel_affiliate,
		referral: m.shop_mkt_channel_referral
	};

	const dimensionLabel = $derived(
		{
			channel: m.shop_mkt_by_channel(),
			source: m.shop_mkt_by_source(),
			campaign: m.shop_mkt_by_campaign(),
			discount: m.shop_mkt_by_discount()
		}[report.by]
	);

	// Tabs set ?by=; "" is the channel view so the default URL stays clean.
	const views: IndexView[] = [
		{ label: m.shop_mkt_by_channel(), value: '' },
		{ label: m.shop_mkt_by_source(), value: 'source' },
		{ label: m.shop_mkt_by_campaign(), value: 'campaign' },
		{ label: m.shop_mkt_by_discount(), value: 'discount' }
	];

	const columns = $derived<Column<Row>[]>([
		{ key: 'key', header: dimensionLabel, cell: keyCell },
		...(report.by === 'source'
			? [{ key: 'medium', header: m.shop_mkt_col_medium(), cell: mediumCell }]
			: []),
		{ key: 'orders', header: m.shop_report_col_orders(), align: 'right', numeric: true, cell: ordersCell },
		{ key: 'revenue', header: m.shop_mkt_col_revenue(), align: 'right', numeric: true, cell: revenueCell },
		{ key: 'aov', header: m.shop_mkt_col_aov(), align: 'right', numeric: true, cell: aovCell },
		{ key: 'net', header: m.shop_mkt_col_net(), align: 'right', numeric: true, cell: netCell, class: 'hidden md:table-cell', mobile: 'hidden' },
		{ key: 'share', header: m.shop_mkt_col_share(), align: 'right', numeric: true, cell: shareCell }
	]);

	const query = $derived(
		new URLSearchParams({
			from: report.from,
			to: report.to,
			by: report.by,
			model: report.model
		}).toString()
	);
	const csvHref = $derived(`/admin/reports/marketing/csv?${query}`);

	const money = (s: number) => formatSatang(s as Satang, 'th');
	const share = (r: Row) =>
		report.totals.revenueSatang > 0
			? `${Math.round((r.revenueSatang / report.totals.revenueSatang) * 100)}%`
			: '—';
</script>

<svelte:head>
	<title>{m.shop_mkt_title()} — {adminBrand()}</title>
</svelte:head>

{#snippet keyCell(r: Row)}
	{#if r.key === null}
		<span class="text-muted-foreground">
			{report.by === 'discount' ? m.shop_mkt_no_code() : m.shop_mkt_not_tracked()}
		</span>
	{:else if report.by === 'channel'}
		<span class="font-medium">{CHANNEL_LABELS[r.key]?.() ?? r.key}</span>
	{:else}
		<span class="font-mono text-xs">{r.key}</span>
	{/if}
{/snippet}
{#snippet mediumCell(r: Row)}<span class="font-mono text-xs">{r.medium ?? '—'}</span>{/snippet}
{#snippet ordersCell(r: Row)}{r.orders}{/snippet}
{#snippet revenueCell(r: Row)}{money(r.revenueSatang)}{/snippet}
{#snippet aovCell(r: Row)}{money(r.aovSatang)}{/snippet}
{#snippet netCell(r: Row)}{money(r.netSatang)}{/snippet}
{#snippet shareCell(r: Row)}{share(r)}{/snippet}

{#snippet rangeForm()}
	<form method="GET" class="flex w-full flex-wrap items-end gap-3">
		{#if report.by !== 'channel'}<input type="hidden" name="by" value={report.by} />{/if}
		<div class="space-y-1">
			<Label for="mkt-from" class="text-xs">{m.shop_report_from()}</Label>
			<Input id="mkt-from" name="from" type="date" value={report.from} class="w-40" />
		</div>
		<div class="space-y-1">
			<Label for="mkt-to" class="text-xs">{m.shop_report_to()}</Label>
			<Input id="mkt-to" name="to" type="date" value={report.to} class="w-40" />
		</div>
		{#if report.by !== 'discount'}
			<div class="space-y-1">
				<Label for="mkt-model" class="text-xs">{m.shop_mkt_model()}</Label>
				<select
					id="mkt-model"
					name="model"
					value={report.model}
					class="block h-11 rounded-md border border-input bg-background px-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 sm:text-sm"
				>
					<option value="last">{m.shop_mkt_model_last()}</option>
					<option value="first">{m.shop_mkt_model_first()}</option>
				</select>
			</div>
		{:else}
			<input type="hidden" name="model" value={report.model} />
		{/if}
		<Button type="submit" variant="secondary">{m.shop_report_apply()}</Button>
	</form>
{/snippet}

<Page
	width="wide"
	title={m.shop_mkt_title()}
	description={m.shop_mkt_description()}
	secondaryActions={[{ label: m.shop_report_export_csv(), href: csvHref, icon: Download }]}
>
	<div class="space-y-[var(--admin-space-section)]">
		<div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
			<MetricTile lead label={m.shop_mkt_col_revenue()} value={money(report.totals.revenueSatang)} />
			<MetricTile label={m.shop_report_col_orders()} value={report.totals.orders} />
			<MetricTile label={m.shop_mkt_col_aov()} value={money(report.totals.aovSatang)} />
			<MetricTile
				label={m.shop_mkt_tracked()}
				value={report.totals.orders > 0
					? `${Math.round((report.totals.attributedOrders / report.totals.orders) * 100)}%`
					: null}
				hint={m.shop_mkt_tracked_hint({
					tracked: report.totals.attributedOrders,
					orders: report.totals.orders
				})}
			/>
		</div>

		<IndexTable
			caption={m.shop_mkt_title()}
			{columns}
			rows={report.rows}
			getKey={(r) => `${r.key ?? ''}|${r.medium ?? ''}`}
			{views}
			viewParam="by"
			search={false}
			toolbarExtra={rangeForm}
		>
			{#snippet empty()}
				<EmptyState class="border-0" title={m.shop_mkt_empty()} />
			{/snippet}
		</IndexTable>

		<p class="text-xs text-muted-foreground">{m.shop_mkt_note()}</p>
	</div>
</Page>
