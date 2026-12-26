<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import { resolve } from '$app/paths';
	import { Ticket, Download } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import { PageShell, PageHeader, Card, StatusBadge } from '$lib/components/admin';
	import { Banner } from '$lib/components/admin/kit';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatMoney } from '$lib/i18n/format';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- the contract's neutral shape
	const p = $derived(data.promotion.shape as Record<string, any>);
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- usage JSON
	const u = $derived(data.usage as Record<string, any>);

	const TYPE_LABELS: Record<string, () => string> = {
		amount_off_products: m.promo_type_amount_off_products,
		amount_off_order: m.promo_type_amount_off_order,
		buy_x_get_y: m.promo_type_buy_x_get_y,
		gift_with_purchase: m.promo_type_gift_with_purchase,
		free_gift: m.promo_type_free_gift,
		free_shipping: m.promo_type_free_shipping,
		spend_tiers: m.promo_type_spend_tiers
	};
	const title = $derived(
		(locale === 'th' ? p.title_localizations?.th : p.title_localizations?.en) ?? p.title
	);
	const baht = (s: number | null | undefined) => (s == null ? '—' : formatMoney(s, locale));
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract value
	function valueText(v: any): string {
		if (!v) return '—';
		if (v.kind === 'percent')
			return v.max_discount_satang ? `${v.percent}% (≤ ${baht(v.max_discount_satang)})` : `${v.percent}%`;
		return v.applies_on_each_item ? m.promo_each_item_value({ amount: baht(v.fixed_satang) }) : baht(v.fixed_satang);
	}
	// eslint-disable-next-line @typescript-eslint/no-explicit-any -- contract targets
	function targetText(t: any): string {
		if (!t || t.scope === 'all') return m.promo_target_all();
		if (t.scope === 'collections') return `${m.promo_target_collection()}: ${(t.collection_refs ?? []).join(', ')}`;
		return [...(t.variant_skus ?? []), ...(t.product_skus ?? [])].join(', ');
	}
	const combines = $derived(
		p.combines_with
			? (['product', 'order', 'shipping'] as const)
					.filter((k) => p.combines_with[k])
					.map((k) => ({ product: m.promo_class_product, order: m.promo_class_order, shipping: m.promo_class_shipping })[k]())
					.join(', ') || m.promo_combines_none()
			: m.promo_combines_none()
	);
	const personal = $derived(data.promotion.method === 'code' && data.promotion.codeSetKind === 'unique');
</script>

<svelte:head>
	<title>{title} — {m.shop_admin_discounts()} — {adminBrand()}</title>
</svelte:head>

<PageShell width="wide">
	<PageHeader title={title} icon={Ticket} backHref="/admin/shop/discounts" backLabel={m.shop_admin_discounts()} />

	<div class="space-y-6">
		{#if form?.error}
			<div role="alert" class="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">{form.error}</div>
		{/if}
		{#if page.url.searchParams.get('created') === '1' && !form}
			<Banner tone="success">{m.promo_created_banner()}</Banner>
		{/if}
		{#if form?.success && 'created' in form && form.created}
			<div role="status" class="rounded-md border border-green-600/50 bg-green-100 p-3 text-sm text-green-800 dark:bg-green-500/15 dark:text-green-300">
				{m.promo_codes_created({ count: String(form.created) })}
			</div>
		{/if}

		<Card title={TYPE_LABELS[p.type]?.() ?? p.type}>
			{#snippet action()}
				<div class="flex items-center gap-2">
					{#if data.promotion.pausedLocally}
						<StatusBadge status="paused" label={m.promo_paused_here()} tone="warning" />
					{:else}
						<StatusBadge domain="discount" status={data.promotion.active ? 'active' : 'disabled'} />
					{/if}
				</div>
			{/snippet}
			<dl class="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
				<div>
					<dt class="text-xs text-muted-foreground">{m.promo_managed_by()}</dt>
					<dd>{data.promotion.managedByConnector ? m.promo_source_connector() : m.promo_source_admin()}</dd>
				</div>
				<div>
					<dt class="text-xs text-muted-foreground">{m.shop_admin_method_label()}</dt>
					<dd>
						{#if data.promotion.method === 'automatic'}{m.shop_admin_method_automatic()}
						{:else if personal}{m.promo_codes_personal()}
						{:else}{m.promo_codes_shared()}: <code class="font-mono">{p.code_set?.shared_code}</code>{/if}
					</dd>
				</div>
				{#if p.value}
					<div>
						<dt class="text-xs text-muted-foreground">{m.shop_admin_col_value()}</dt>
						<dd>{valueText(p.value)}</dd>
					</div>
				{/if}
				{#if p.targets}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_applies_to()}</dt>
						<dd class="font-mono text-xs">{targetText(p.targets)}</dd>
					</div>
				{/if}
				{#if p.conditions?.buys}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_buy_items()}</dt>
						<dd>{p.conditions.buys.quantity ?? baht(p.conditions.buys.amount_satang)} × <span class="font-mono text-xs">{targetText(p.conditions.buys.items)}</span></dd>
					</div>
				{/if}
				{#if p.rewards?.gift_variant_sku}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_gift_sku()}</dt>
						<dd><span class="font-mono">{p.rewards.gift_variant_sku}</span> × {p.rewards.quantity}</dd>
					</div>
				{:else if p.rewards?.items}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_get_items()}</dt>
						<dd>{p.rewards.quantity} × <span class="font-mono text-xs">{targetText(p.rewards.items)}</span> ({p.rewards.percent}%)</dd>
					</div>
				{/if}
				{#if p.conditions?.min_subtotal_satang}
					<div>
						<dt class="text-xs text-muted-foreground">{m.shop_admin_min_order()}</dt>
						<dd>{baht(p.conditions.min_subtotal_satang)}</dd>
					</div>
				{/if}
				{#if p.conditions?.tiers}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_type_spend_tiers()}</dt>
						<dd>
							{#each p.conditions.tiers as t, i (i)}
								<div>{baht(t.min_subtotal_satang)} → {valueText(t.value)}</div>
							{/each}
						</dd>
					</div>
				{/if}
				<div>
					<dt class="text-xs text-muted-foreground">{m.promo_combines()}</dt>
					<dd>{combines}</dd>
				</div>
				{#if data.promotion.redemptionScope === 'global'}
					<div>
						<dt class="text-xs text-muted-foreground">{m.promo_scope()}</dt>
						<dd>{m.promo_scope_global()}</dd>
					</div>
				{/if}
			</dl>
			<div class="mt-4 flex flex-wrap gap-2">
				{#if data.promotion.managedByConnector}
					<form method="POST" action="?/pauseHere" use:enhance>
						<Button type="submit" variant="outline" size="sm">
							{data.promotion.pausedLocally ? m.promo_resume_here() : m.promo_pause_here()}
						</Button>
					</form>
					<p class="self-center text-xs text-muted-foreground">{m.promo_connector_readonly()}</p>
				{:else}
					<form method="POST" action="?/toggle" use:enhance>
						<Button type="submit" variant="outline" size="sm">
							{data.promotion.active ? m.shop_admin_disable() : m.shop_admin_enable()}
						</Button>
					</form>
				{/if}
			</div>
		</Card>

		<Card title={m.promo_usage()}>
			<dl class="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
				<div><dt class="text-xs text-muted-foreground">{m.promo_usage_redeemed()}</dt><dd class="tabular-nums">{u.redeemed}</dd></div>
				<div><dt class="text-xs text-muted-foreground">{m.promo_usage_reserved()}</dt><dd class="tabular-nums">{u.reserved}</dd></div>
				<div><dt class="text-xs text-muted-foreground">{m.promo_usage_orders()}</dt><dd class="tabular-nums">{u.orders}</dd></div>
				<div><dt class="text-xs text-muted-foreground">{m.promo_usage_discount()}</dt><dd class="tabular-nums">{baht(u.discount_satang)}</dd></div>
			</dl>
		</Card>

		{#if data.promotion.method === 'code'}
			<Card title={m.promo_codes_title({ count: String(data.codeTotal) })}>
				{#snippet action()}
					<a class="inline-flex min-h-11 items-center gap-1 text-sm underline underline-offset-2 md:min-h-0" href={resolve('/(admin)/admin/shop/discounts/[id]/codes.csv', { id: data.promotion.id })} download>
						<Download class="size-4" aria-hidden="true" />{m.promo_codes_export()}
					</a>
				{/snippet}
				{#if personal && !data.promotion.managedByConnector}
					<form method="POST" action="?/generate" use:enhance class="mb-4 grid gap-3 sm:grid-cols-[1fr_1fr_2fr_auto] sm:items-end">
						<div class="space-y-1">
							<Label for="g_prefix" class="text-xs">{m.promo_codes_prefix()}</Label>
							<Input id="g_prefix" name="prefix" maxlength={12} placeholder="NY" class="font-mono" />
						</div>
						<div class="space-y-1">
							<Label for="g_count" class="text-xs">{m.promo_codes_count()}</Label>
							<Input id="g_count" name="count" type="number" min="1" max={data.maxBatch} value="10" />
						</div>
						<div class="space-y-1">
							<Label for="g_emails" class="text-xs">{m.promo_codes_emails()}</Label>
							<textarea id="g_emails" name="emails" rows="2" class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm" placeholder={m.admin_ph_customer_emails()}></textarea>
						</div>
						<Button type="submit">{m.promo_codes_generate()}</Button>
						<p class="text-xs text-muted-foreground sm:col-span-4">{m.promo_codes_generate_help({ max: String(data.maxBatch) })}</p>
					</form>
				{/if}
				{#if data.codes.length === 0}
					<p class="text-sm text-muted-foreground">{m.promo_codes_none()}</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-sm">
							<thead class="text-left text-xs text-muted-foreground">
								<tr>
									<th scope="col" class="py-2 pr-3 font-medium">{m.shop_admin_col_code()}</th>
									<th scope="col" class="py-2 pr-3 font-medium">{m.shop_admin_col_used()}</th>
									<th scope="col" class="py-2 pr-3 font-medium">{m.promo_codes_for()}</th>
									<th scope="col" class="py-2 pr-3 font-medium">{m.promo_codes_expires()}</th>
									<th scope="col" class="py-2 font-medium">{m.cms_filter_status()}</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-border">
								{#each data.codes as c (c.id)}
									<tr>
										<td class="py-2 pr-3 font-mono">{c.code}</td>
										<td class="py-2 pr-3 tabular-nums">{c.uses}{c.max_uses ? ` / ${c.max_uses}` : ''}</td>
										<td class="py-2 pr-3">{c.customer_email ?? c.customer_phone ?? '—'}</td>
										<td class="py-2 pr-3">{c.expires_at ? new Date(c.expires_at).toLocaleDateString(locale === 'th' ? 'th-TH' : 'en-GB') : '—'}</td>
										<td class="py-2"><StatusBadge domain="discount" status={c.status === 'active' ? 'active' : 'disabled'} /></td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
					{#if data.codeTotal > data.codes.length}
						<p class="mt-2 text-xs text-muted-foreground">{m.promo_codes_more({ shown: String(data.codes.length), total: String(data.codeTotal) })}</p>
					{/if}
				{/if}
			</Card>
		{/if}
	</div>
</PageShell>
