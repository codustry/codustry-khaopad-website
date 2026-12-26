<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Ticket, Plus } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import { PageShell, PageHeader, DataTable, StatusBadge, type Column } from '$lib/components/admin';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatMoney } from '$lib/i18n/format';
	import * as m from '$lib/paraglide/messages';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	let kind = $state<'fixed_satang' | 'percent' | 'free_shipping'>('percent');
	let method = $state<'code' | 'automatic'>('code');
	let submitting = $state(false);
	// Promotions v2 form.
	let mode = $state<'simple' | 'promotion'>('simple');
	let pType = $state<string>('amount_off_products');
	let pMethod = $state<'code' | 'automatic'>('automatic');
	let codeKind = $state<'shared' | 'unique'>('shared');
	let valueKind = $state<'percent' | 'fixed'>('percent');
	let targetScope = $state<'all' | 'variants' | 'collections'>('all');
	let buyScope = $state<'all' | 'variants' | 'collections'>('all');
	let getScope = $state<'all' | 'variants' | 'collections'>('all');

	const TYPE_LABELS: Record<string, () => string> = {
		amount_off_products: m.promo_type_amount_off_products,
		amount_off_order: m.promo_type_amount_off_order,
		buy_x_get_y: m.promo_type_buy_x_get_y,
		gift_with_purchase: m.promo_type_gift_with_purchase,
		free_gift: m.promo_type_free_gift,
		free_shipping: m.promo_type_free_shipping,
		spend_tiers: m.promo_type_spend_tiers
	};
	const selectClass =
		'w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2';

	type Code = PageData['codes'][number];

	const KIND_LABELS: Record<string, () => string> = {
		percent: m.shop_discount_type_percent,
		fixed_satang: m.shop_discount_type_fixed,
		free_shipping: m.shop_discount_type_free_shipping
	};

	const columns: Column<Code>[] = [
		{ key: 'code', header: m.shop_admin_col_code(), cell: codeCell },
		{ key: 'method', header: m.shop_admin_col_method(), cell: methodCell },
		{ key: 'kind', header: m.shop_admin_col_type(), cell: kindCell },
		{ key: 'value', header: m.shop_admin_col_value(), align: 'right', numeric: true, cell: valueCell },
		{ key: 'used', header: m.shop_admin_col_used(), align: 'right', numeric: true, cell: usedCell },
		{ key: 'status', header: m.cms_filter_status(), cell: statusCell },
		{ key: 'actions', header: '', align: 'right', class: 'w-24', cell: actionsCell }
	];
</script>

{#snippet codeCell(c: Code)}
	{#if c.engineVersion === 2}
		<a class="font-medium underline-offset-2 hover:underline" href={resolve('/(admin)/admin/shop/discounts/[id]', { id: c.id })}>{c.title ?? '—'}</a>
		<div class="mt-0.5 text-xs text-muted-foreground">
			{c.source?.startsWith('connector:') ? m.promo_source_connector() : m.promo_source_admin()}
			{#if c.method === 'code'}· {c.codeSetKind === 'unique' ? m.promo_codes_personal() : m.promo_codes_shared()}{/if}
		</div>
	{:else if c.method === 'automatic'}
		<!-- The AUTO-* sentinel is an implementation detail, not a code
		     anyone can type — show the description (or a dash) instead. -->
		<span class="text-sm">{c.description ?? '—'}</span>
	{:else}
		<code class="font-mono font-medium">{c.code}</code>
		{#if c.description}
			<div class="mt-0.5 text-xs text-muted-foreground">{c.description}</div>
		{/if}
	{/if}
{/snippet}

{#snippet methodCell(c: Code)}
	<span class="text-xs text-muted-foreground">
		{c.method === 'automatic' ? m.shop_admin_method_automatic() : m.shop_admin_method_code()}
	</span>
{/snippet}

{#snippet kindCell(c: Code)}
	<span class="text-xs text-muted-foreground"
		>{c.engineVersion === 2 && c.type ? (TYPE_LABELS[c.type]?.() ?? c.type) : (KIND_LABELS[c.kind]?.() ?? c.kind)}</span
	>
{/snippet}

{#snippet valueCell(c: Code)}
	{#if c.engineVersion === 2}
		<a class="text-sm underline underline-offset-2" href={resolve('/(admin)/admin/shop/discounts/[id]', { id: c.id })}>{m.promo_view()}</a>
	{:else if c.kind === 'percent'}
		{c.valuePercent}%
	{:else if c.kind === 'fixed_satang' && c.valueSatang != null}
		{formatMoney(c.valueSatang, getLocale())}
	{:else}
		—
	{/if}
{/snippet}

{#snippet usedCell(c: Code)}
	{c.redemptions}{#if c.maxRedemptions}<span class="text-muted-foreground">
			/ {c.maxRedemptions}</span
		>{/if}
{/snippet}

{#snippet statusCell(c: Code)}
	{#if c.pausedLocally}
		<StatusBadge status="paused" label={m.promo_paused_here()} tone="warning" />
	{:else}
		<StatusBadge domain="discount" status={c.active ? 'active' : 'disabled'} />
	{/if}
{/snippet}

{#snippet actionsCell(c: Code)}
	{#if c.engineVersion === 2}
		<a class="text-sm underline underline-offset-2" href={resolve('/(admin)/admin/shop/discounts/[id]', { id: c.id })}>{m.promo_manage()}</a>
	{:else}
	<form method="POST" action="?/toggle" use:enhance>
		<input type="hidden" name="id" value={c.id} />
		<Button type="submit" variant="ghost" size="sm">
			{c.active ? m.shop_admin_disable() : m.shop_admin_enable()}
		</Button>
	</form>
	{/if}
{/snippet}

{#snippet targetFields(prefix: string, scope: 'all' | 'variants' | 'collections', setScope: (v: 'all' | 'variants' | 'collections') => void, label: string)}
	<div class="space-y-2 rounded-md border border-border p-3">
		<Label for="{prefix}_scope" class="text-xs">{label}</Label>
		<select id="{prefix}_scope" name="{prefix}_scope" class={selectClass} value={scope} onchange={(e) => setScope((e.currentTarget as HTMLSelectElement).value as 'all' | 'variants' | 'collections')}>
			<option value="all">{m.promo_target_all()}</option>
			<option value="variants">{m.promo_target_skus()}</option>
			<option value="collections">{m.promo_target_collection()}</option>
		</select>
		{#if scope === 'variants'}
			<textarea name="{prefix}_skus" rows="2" aria-label={m.promo_target_skus_help()} placeholder="TEE-M-BLK, TEE-L-BLK" class="w-full rounded-md border border-input bg-background px-3 py-1.5 font-mono text-sm"></textarea>
			<p class="text-xs text-muted-foreground">{m.promo_target_skus_help()}</p>
		{:else if scope === 'collections'}
			<select name="{prefix}_collection" class={selectClass} aria-label={m.promo_target_collection()}>
				{#each data.collections as c (c.slug)}
					<option value={c.slug}>{c.title}</option>
				{/each}
			</select>
		{/if}
	</div>
{/snippet}

<svelte:head>
	<title>{m.shop_admin_discounts()} — {m.cms_app_name()}</title>
</svelte:head>

<PageShell width="wide">
	<PageHeader title={m.shop_admin_discounts()} icon={Ticket} />

	<div class="space-y-6">
	{#if form?.error}
		<div role="alert" class="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive">
			{form.error}
		</div>
	{/if}
	{#if form?.success && form.message}
		<div
			class="rounded-md border border-green-600/50 bg-green-100 p-3 text-sm text-green-800 dark:bg-green-500/15 dark:text-green-300"
		>
			{form.message}
		</div>
	{/if}

	<div class="flex gap-2" role="tablist" aria-label={m.shop_admin_new_code()}>
		<Button type="button" role="tab" aria-selected={mode === 'simple'} variant={mode === 'simple' ? 'default' : 'outline'} size="sm" onclick={() => (mode = 'simple')}>{m.promo_mode_simple()}</Button>
		<Button type="button" role="tab" aria-selected={mode === 'promotion'} variant={mode === 'promotion' ? 'default' : 'outline'} size="sm" onclick={() => (mode = 'promotion')}>{m.promo_mode_promotion()}</Button>
	</div>

	{#if mode === 'promotion'}
	<section class="space-y-4 rounded-lg border border-border p-4">
		<h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">{m.promo_new()}</h2>
		<form method="POST" action="?/createPromotion" use:enhance={() => { submitting = true; return async ({ update }) => { await update(); submitting = false; }; }} class="space-y-3">
			<div class="grid gap-3 sm:grid-cols-2">
				<div class="space-y-1">
					<Label for="p_type" class="text-xs">{m.shop_admin_col_type()}</Label>
					<select id="p_type" name="type" bind:value={pType} class={selectClass}>
						{#each Object.keys(TYPE_LABELS) as t (t)}
							<option value={t}>{TYPE_LABELS[t]()}</option>
						{/each}
					</select>
				</div>
				<div class="space-y-1">
					<Label for="p_method" class="text-xs">{m.shop_admin_method_label()}</Label>
					<select id="p_method" name="method" bind:value={pMethod} class={selectClass}>
						<option value="automatic">{m.shop_admin_method_automatic()}</option>
						<option value="code">{m.shop_admin_method_code()}</option>
					</select>
				</div>
				<div class="space-y-1">
					<Label for="p_title" class="text-xs">{m.promo_title_en()}</Label>
					<Input id="p_title" name="title" required maxlength={120} />
				</div>
				<div class="space-y-1">
					<Label for="p_title_th" class="text-xs">{m.promo_title_th()}</Label>
					<Input id="p_title_th" name="title_th" maxlength={120} />
				</div>
			</div>

			{#if pMethod === 'code'}
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1">
						<Label for="p_code_kind" class="text-xs">{m.promo_code_kind()}</Label>
						<select id="p_code_kind" name="code_kind" bind:value={codeKind} class={selectClass}>
							<option value="shared">{m.promo_codes_shared()}</option>
							<option value="unique">{m.promo_codes_personal()}</option>
						</select>
					</div>
					{#if codeKind === 'shared'}
						<div class="space-y-1">
							<Label for="p_shared" class="text-xs">{m.shop_admin_code_label()}</Label>
							<Input id="p_shared" name="shared_code" required maxlength={32} placeholder="NEWYEAR" />
						</div>
					{:else}
						<div class="grid grid-cols-3 gap-2">
							<div class="space-y-1">
								<Label for="p_cmu" class="text-xs">{m.promo_code_max_uses()}</Label>
								<Input id="p_cmu" name="code_max_uses" type="number" min="1" value="1" />
							</div>
							<div class="space-y-1">
								<Label for="p_ced" class="text-xs">{m.promo_code_expiry_days()}</Label>
								<Input id="p_ced" name="code_expiry_days" type="number" min="1" placeholder="7" />
							</div>
							<div class="space-y-1">
								<Label for="p_cb" class="text-xs">{m.promo_code_bind()}</Label>
								<select id="p_cb" name="code_bind" class={selectClass}>
									<option value="none">{m.promo_code_bind_none()}</option>
									<option value="email">{m.promo_code_bind_email()}</option>
								</select>
							</div>
						</div>
					{/if}
				</div>
			{/if}

			{#if pType === 'amount_off_products' || pType === 'amount_off_order'}
				<div class="grid gap-3 sm:grid-cols-3">
					<div class="space-y-1">
						<Label for="p_vk" class="text-xs">{m.shop_admin_kind()}</Label>
						<select id="p_vk" name="value_kind" bind:value={valueKind} class={selectClass}>
							<option value="percent">{m.shop_admin_kind_percent()}</option>
							<option value="fixed">{m.shop_admin_kind_fixed()}</option>
						</select>
					</div>
					{#if valueKind === 'percent'}
						<div class="space-y-1">
							<Label for="p_vp" class="text-xs">{m.shop_admin_percent_label()}</Label>
							<Input id="p_vp" name="value_percent" type="number" min="0.01" max="100" step="0.01" required />
						</div>
						<div class="space-y-1">
							<Label for="p_cap" class="text-xs">{m.promo_max_discount()}</Label>
							<Input id="p_cap" name="max_discount_baht" inputmode="decimal" />
						</div>
					{:else}
						<div class="space-y-1">
							<Label for="p_vb" class="text-xs">{m.shop_admin_amount_off()}</Label>
							<Input id="p_vb" name="value_baht" inputmode="decimal" required />
						</div>
						{#if pType === 'amount_off_products'}
							<label class="flex items-center gap-2 self-end pb-2 text-sm">
								<input type="checkbox" name="each_item" class="size-4" />{m.promo_each_item()}
							</label>
						{/if}
					{/if}
				</div>
			{/if}

			{#if pType === 'amount_off_products'}
				{@render targetFields('target', targetScope, (v) => (targetScope = v), m.promo_applies_to())}
				<label class="flex items-center gap-2 text-sm">
					<input type="checkbox" name="exclude_on_sale" class="size-4" />{m.promo_exclude_on_sale()}
				</label>
			{/if}

			{#if pType === 'buy_x_get_y'}
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-2">
						<Label for="p_bq" class="text-xs">{m.promo_buy_quantity()}</Label>
						<Input id="p_bq" name="buy_quantity" type="number" min="1" required value="2" />
						{@render targetFields('buy', buyScope, (v) => (buyScope = v), m.promo_buy_items())}
					</div>
					<div class="space-y-2">
						<div class="grid grid-cols-2 gap-2">
							<div class="space-y-1">
								<Label for="p_gq" class="text-xs">{m.promo_get_quantity()}</Label>
								<Input id="p_gq" name="get_quantity" type="number" min="1" required value="1" />
							</div>
							<div class="space-y-1">
								<Label for="p_gp" class="text-xs">{m.promo_get_percent()}</Label>
								<Input id="p_gp" name="get_percent" type="number" min="1" max="100" value="100" />
							</div>
						</div>
						{@render targetFields('get', getScope, (v) => (getScope = v), m.promo_get_items())}
					</div>
				</div>
				<div class="space-y-1 sm:w-1/3">
					<Label for="p_upo" class="text-xs">{m.promo_uses_per_order()}</Label>
					<Input id="p_upo" name="uses_per_order" type="number" min="1" />
				</div>
			{/if}

			{#if pType === 'gift_with_purchase' || pType === 'free_gift'}
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1">
						<Label for="p_gs" class="text-xs">{m.promo_gift_sku()}</Label>
						<Input id="p_gs" name="gift_sku" required class="font-mono" placeholder="MINI-5ML" />
						<p class="text-xs text-muted-foreground">{m.promo_gift_help()}</p>
					</div>
					<div class="space-y-1">
						<Label for="p_gqq" class="text-xs">{m.promo_gift_quantity()}</Label>
						<Input id="p_gqq" name="gift_quantity" type="number" min="1" value="1" />
					</div>
				</div>
				{#if pType === 'gift_with_purchase'}
					{@render targetFields('buy', buyScope, (v) => (buyScope = v), m.promo_gift_when_buying())}
				{/if}
			{/if}

			{#if pType === 'free_shipping'}
				<div class="space-y-1 sm:w-1/3">
					<Label for="p_msb" class="text-xs">{m.promo_max_shipping()}</Label>
					<Input id="p_msb" name="max_shipping_baht" inputmode="decimal" />
				</div>
			{/if}

			{#if pType === 'spend_tiers'}
				<div class="space-y-2">
					{#each [1, 2, 3] as i (i)}
						<div class="grid grid-cols-2 gap-2">
							<Input name="tier{i}_min_baht" inputmode="decimal" aria-label={m.promo_tier_min({ n: String(i) })} placeholder={m.promo_tier_min({ n: String(i) })} />
							<Input name="tier{i}_off_baht" inputmode="decimal" aria-label={m.promo_tier_off({ n: String(i) })} placeholder={m.promo_tier_off({ n: String(i) })} />
						</div>
					{/each}
				</div>
			{/if}

			{#if pType !== 'spend_tiers'}
				<div class="grid gap-3 sm:grid-cols-2">
					<div class="space-y-1">
						<Label for="p_mins" class="text-xs">{m.shop_admin_min_order()}</Label>
						<Input id="p_mins" name="min_subtotal_baht" inputmode="decimal" />
					</div>
					<div class="space-y-1">
						<Label for="p_minq" class="text-xs">{m.promo_min_quantity()}</Label>
						<Input id="p_minq" name="min_quantity" type="number" min="1" />
					</div>
				</div>
			{/if}

			<fieldset class="space-y-1">
				<legend class="text-xs font-medium">{m.promo_combines()}</legend>
				<div class="flex flex-wrap gap-4 text-sm">
					<label class="flex items-center gap-2"><input type="checkbox" name="combines_product" class="size-4" />{m.promo_class_product()}</label>
					<label class="flex items-center gap-2"><input type="checkbox" name="combines_order" class="size-4" />{m.promo_class_order()}</label>
					<label class="flex items-center gap-2"><input type="checkbox" name="combines_shipping" class="size-4" />{m.promo_class_shipping()}</label>
				</div>
				<p class="text-xs text-muted-foreground">{m.promo_combines_help()}</p>
			</fieldset>

			<div class="grid gap-3 sm:grid-cols-4">
				<div class="space-y-1">
					<Label for="p_mr" class="text-xs">{m.shop_admin_max_redemptions()}</Label>
					<Input id="p_mr" name="max_redemptions" type="number" min="1" />
				</div>
				<div class="space-y-1">
					<Label for="p_mpc" class="text-xs">{m.shop_admin_max_per_customer()}</Label>
					<Input id="p_mpc" name="max_per_customer" type="number" min="1" />
				</div>
				<div class="space-y-1">
					<Label for="p_sa" class="text-xs">{m.promo_starts()}</Label>
					<Input id="p_sa" name="starts_at" type="datetime-local" />
				</div>
				<div class="space-y-1">
					<Label for="p_ea" class="text-xs">{m.promo_ends()}</Label>
					<Input id="p_ea" name="ends_at" type="datetime-local" />
				</div>
			</div>

			<div class="flex justify-end">
				<Button type="submit" disabled={submitting}>
					<Plus class="mr-2 h-4 w-4" />
					{submitting ? m.shop_admin_creating() : m.promo_create()}
				</Button>
			</div>
		</form>
	</section>
	{:else}
	<section class="space-y-4 rounded-lg border border-border p-4">
		<h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
			{m.shop_admin_new_code()}
		</h2>
		<form
			method="POST"
			action="?/create"
			use:enhance={() => {
				submitting = true;
				return async ({ update }) => {
					await update({ reset: true });
					submitting = false;
				};
			}}
			class="space-y-3"
		>
			<div class="grid grid-cols-2 gap-3">
				<div class="space-y-1">
					<Label for="method" class="text-xs">{m.shop_admin_method_label()}</Label>
					<select
						id="method"
						name="method"
						bind:value={method}
						class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
					>
						<option value="code">{m.shop_admin_method_code()}</option>
						<option value="automatic">{m.shop_admin_method_automatic()}</option>
					</select>
					{#if method === 'automatic'}
						<p class="text-xs text-muted-foreground">{m.shop_admin_automatic_hint()}</p>
					{/if}
				</div>
				<div class="space-y-1">
					<Label for="kind" class="text-xs">{m.shop_admin_kind()}</Label>
					<select
						id="kind"
						name="kind"
						bind:value={kind}
						class="w-full rounded-md border border-input bg-background px-3 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
					>
						<option value="percent">{m.shop_admin_kind_percent()}</option>
						<option value="fixed_satang">{m.shop_admin_kind_fixed()}</option>
						<!-- Enabled since v3.13's server-priced shipping (#158) — the
						     v3.5 "no shipping yet" block is gone. -->
						<option value="free_shipping">{m.shop_admin_kind_free_shipping()}</option>
					</select>
				</div>
			</div>

			{#if method === 'code'}
				<div class="space-y-1">
					<Label for="code" class="text-xs">{m.shop_admin_code_label()}</Label>
					<Input id="code" name="code" required maxlength={32} placeholder="SAVE10" />
				</div>
			{/if}

			{#if kind === 'percent'}
				<div class="space-y-1">
					<Label for="value_percent" class="text-xs">{m.shop_admin_percent_label()}</Label>
					<Input
						id="value_percent"
						name="value_percent"
						type="number"
						min="0.01"
						max="100"
						step="0.01"
						required
					/>
				</div>
			{:else if kind === 'fixed_satang'}
				<div class="space-y-1">
					<Label for="value_baht" class="text-xs">{m.shop_admin_amount_off()}</Label>
					<Input
						id="value_baht"
						name="value_baht"
						inputmode="decimal"
						pattern={'[0-9]+(\\.[0-9]{1,2})?'}
						required
					/>
				</div>
			{/if}

			<div class="grid grid-cols-3 gap-3">
				<div class="space-y-1">
					<Label for="max_redemptions" class="text-xs">{m.shop_admin_max_redemptions()}</Label>
					<Input id="max_redemptions" name="max_redemptions" type="number" min="0" />
				</div>
				<div class="space-y-1">
					<Label for="max_per_customer" class="text-xs">{m.shop_admin_max_per_customer()}</Label>
					<Input id="max_per_customer" name="max_per_customer" type="number" min="0" />
				</div>
				<div class="space-y-1">
					<Label for="min_order_baht" class="text-xs">{m.shop_admin_min_order()}</Label>
					<Input
						id="min_order_baht"
						name="min_order_baht"
						inputmode="decimal"
						pattern={'[0-9]+(\\.[0-9]{1,2})?'}
					/>
				</div>
			</div>

			<div class="space-y-1">
				<Label for="description" class="text-xs">{m.shop_admin_description_internal()}</Label>
				<Input id="description" name="description" maxlength={200} />
			</div>

			<div class="flex justify-end">
				<Button type="submit" disabled={submitting}>
					<Plus class="mr-2 h-4 w-4" />
					{submitting ? m.shop_admin_creating() : m.shop_admin_create_code()}
				</Button>
			</div>
		</form>
	</section>
	{/if}

	<section>
		<h2 class="mb-3 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
			{m.shop_admin_existing_codes({ count: String(data.codes.length) })}
		</h2>
		<DataTable {columns} rows={data.codes} getKey={(c) => c.id}>
			{#snippet empty()}
				<p class="text-sm text-muted-foreground">{m.shop_admin_no_codes()}</p>
			{/snippet}
		</DataTable>
	</section>
	</div>
</PageShell>
