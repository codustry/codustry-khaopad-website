<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import { Plus } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import {
		Badge,
		Banner,
		Card,
		CheckboxRow,
		DataTable,
		FormField,
		List,
		Page,
		Section,
		Select,
		Stack,
		Textarea,
		TextInput,
		type Column
	} from '$lib/components/admin/kit';
	import { getLocale } from '$lib/paraglide/runtime';
	import { discountValueText } from '$lib/shop/discount-value';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { PageData, ActionData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();

	// The list comes first; the create form opens on demand (and stays
	// open after a failed submit so the error sits next to the fields).
	let createOpen = $state(false);
	$effect(() => {
		if (form?.error) createOpen = true;
	});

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

	type Code = PageData['codes'][number];

	const KIND_LABELS: Record<string, () => string> = {
		percent: m.shop_discount_type_percent,
		fixed_satang: m.shop_discount_type_fixed,
		free_shipping: m.shop_discount_type_free_shipping
	};

	const typeLabel = (c: Code) =>
		c.engineVersion === 2 && c.type
			? (TYPE_LABELS[c.type]?.() ?? c.type)
			: (KIND_LABELS[c.kind]?.() ?? c.kind);
	const methodLabel = (c: Code) =>
		c.method === 'automatic' ? m.shop_admin_method_automatic() : m.shop_admin_method_code();
	/** The row's name: a promotion's title, a typed code, or an automatic discount's note. */
	const nameOf = (c: Code) =>
		c.engineVersion === 2
			? (c.title ?? '—')
			: c.method === 'automatic'
				? (c.description ?? m.shop_admin_method_automatic())
				: c.code;
	/** Kind-aware: a v2 tier / BXGY / gift promotion has no single value and shows a dash. */
	const valueText = (c: Code): string => discountValueText(c, locale);
	const usedText = (c: Code) =>
		c.maxRedemptions ? `${c.redemptions} / ${c.maxRedemptions}` : String(c.redemptions);
	/** v2 rows open the promotion; v1 rows open their edit page (the same URL redirects). */
	const detailHref = (c: Code) => resolve('/(admin)/admin/shop/discounts/[id]', { id: c.id });

	const createdText = $derived(
		form?.success && 'created' in form
			? form.created
				? m.shop_discount_created_code({ code: form.created })
				: m.shop_discount_created_automatic()
			: null
	);

	const columns: Column<Code>[] = [
		{ key: 'code', header: m.shop_admin_col_code(), cell: codeCell },
		{ key: 'kind', header: m.shop_admin_col_type(), cell: kindCell },
		{ key: 'value', header: m.shop_admin_col_value(), align: 'right', numeric: true, cell: valueCell },
		{ key: 'used', header: m.shop_admin_col_used(), align: 'right', numeric: true, cell: usedCell },
		{ key: 'status', header: m.cms_filter_status(), cell: statusCell },
		{ key: 'actions', header: '', align: 'right', cell: actionsCell }
	];
</script>

{#snippet codeCell(c: Code)}
	<a
		class="font-medium underline-offset-2 hover:underline {c.engineVersion !== 2 && c.method === 'code'
			? 'font-mono'
			: ''}"
		href={detailHref(c)}>{nameOf(c)}</a
	>
	<div class="type-help ink-subdued">
		{#if c.engineVersion === 2}
			{c.source?.startsWith('connector:') ? m.promo_source_connector() : m.promo_source_admin()}
			{#if c.method === 'code'}· {c.codeSetKind === 'unique' ? m.promo_codes_personal() : m.promo_codes_shared()}{/if}
		{:else}
			{methodLabel(c)}{#if c.method === 'code' && c.description}
				· {c.description}{/if}
		{/if}
	</div>
{/snippet}

{#snippet kindCell(c: Code)}
	<span class="type-help ink-subdued">{typeLabel(c)}</span>
{/snippet}

{#snippet valueCell(c: Code)}
	{valueText(c)}
{/snippet}

{#snippet usedCell(c: Code)}
	{usedText(c)}
{/snippet}

{#snippet statusCell(c: Code)}
	{#if c.pausedLocally}
		<Badge status="paused" label={m.promo_paused_here()} tone="warning" />
	{:else}
		<Badge domain="discount" status={c.active ? 'active' : 'disabled'} />
	{/if}
{/snippet}

{#snippet toggleForm(c: Code)}
	<form method="POST" action="?/toggle" use:enhance>
		<input type="hidden" name="id" value={c.id} />
		<Button type="submit" variant="outline" size="sm">
			{c.active ? m.shop_admin_disable() : m.shop_admin_enable()}
		</Button>
	</form>
{/snippet}

{#snippet actionsCell(c: Code)}
	<div class="flex items-center justify-end gap-2">
		{#if c.engineVersion !== 2}
			{@render toggleForm(c)}
		{/if}
		<Button href={detailHref(c)} variant="ghost" size="sm">{m.promo_manage()}</Button>
	</div>
{/snippet}

{#snippet targetFields(prefix: string, scope: 'all' | 'variants' | 'collections', setScope: (v: 'all' | 'variants' | 'collections') => void, label: string)}
	<Stack gap="tight">
		<FormField {label} id="{prefix}_scope">
			{#snippet control(a)}
				<Select
					id={a.id}
					name="{prefix}_scope"
					value={scope}
					onchange={(e) =>
						setScope((e.currentTarget as HTMLSelectElement).value as 'all' | 'variants' | 'collections')}
				>
					<option value="all">{m.promo_target_all()}</option>
					<option value="variants">{m.promo_target_skus()}</option>
					<option value="collections">{m.promo_target_collection()}</option>
				</Select>
			{/snippet}
		</FormField>
		{#if scope === 'variants'}
			<FormField label={m.promo_target_skus()} help={m.promo_target_skus_help()} labelHidden>
				{#snippet control(a)}
					<Textarea
						id={a.id}
						aria-describedby={a.describedBy}
						name="{prefix}_skus"
						rows={2}
						placeholder="TEE-M-01, TEE-L-01"
						class="font-mono"
					/>
				{/snippet}
			</FormField>
		{:else if scope === 'collections'}
			<Select name="{prefix}_collection" aria-label={m.promo_target_collection()}>
				{#each data.collections as c (c.slug)}
					<option value={c.slug}>{c.title}</option>
				{/each}
			</Select>
		{/if}
	</Stack>
{/snippet}

{#snippet numberField(id: string, name: string, label: string, attrs: Record<string, string | number | boolean> = {})}
	<FormField {label} {id} optional={!attrs.required}>
		{#snippet control(a)}
			<TextInput id={a.id} {name} type="number" width="short" {...attrs} />
		{/snippet}
	</FormField>
{/snippet}

{#snippet bahtField(id: string, name: string, label: string, required = false)}
	<FormField {label} {id} {required} optional={!required}>
		{#snippet control(a)}
			<TextInput
				id={a.id}
				{name}
				inputmode="decimal"
				pattern={'[0-9]+(\\.[0-9]{1,2})?'}
				prefix="฿"
				width="short"
				{required}
			/>
		{/snippet}
	</FormField>
{/snippet}

{#snippet scheduleFields()}
	<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
		<FormField label={m.promo_starts()} id="{mode}_starts_at" optional>
			{#snippet control(a)}
				<TextInput id={a.id} name="starts_at" type="datetime-local" />
			{/snippet}
		</FormField>
		<FormField label={m.promo_ends()} id="{mode}_ends_at" optional>
			{#snippet control(a)}
				<TextInput id={a.id} name="ends_at" type="datetime-local" />
			{/snippet}
		</FormField>
	</div>
{/snippet}

<svelte:head>
	<title>{m.shop_admin_discounts()} — {adminBrand()}</title>
</svelte:head>

<Page
	title={m.shop_admin_discounts()}
	width="wide"
	primaryAction={createOpen
		? undefined
		: { label: m.shop_discount_new(), icon: Plus, onSelect: () => (createOpen = true) }}
>
	<Stack gap="section">
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{/if}
		{#if createdText}
			<Banner tone="success">{createdText}</Banner>
		{/if}

		{#if createOpen}
			<Card title={m.shop_discount_new()} flush>
				<div class="flex flex-wrap gap-2 px-[var(--admin-space-card)] pt-[var(--admin-space-card)]" role="tablist" aria-label={m.shop_admin_new_code()}>
					<Button type="button" role="tab" aria-selected={mode === 'simple'} variant={mode === 'simple' ? 'default' : 'outline'} size="sm" onclick={() => (mode = 'simple')}>{m.promo_mode_simple()}</Button>
					<Button type="button" role="tab" aria-selected={mode === 'promotion'} variant={mode === 'promotion' ? 'default' : 'outline'} size="sm" onclick={() => (mode = 'promotion')}>{m.promo_mode_promotion()}</Button>
				</div>

				{#if mode === 'promotion'}
					<form method="POST" action="?/createPromotion" use:enhance={() => { submitting = true; return async ({ update }) => { await update(); submitting = false; }; }}>
						<Section>
							<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
								<FormField label={m.shop_admin_col_type()} id="p_type">
									{#snippet control(a)}
										<Select id={a.id} name="type" bind:value={pType}>
											{#each Object.keys(TYPE_LABELS) as t (t)}
												<option value={t}>{TYPE_LABELS[t]()}</option>
											{/each}
										</Select>
									{/snippet}
								</FormField>
								<FormField label={m.shop_admin_method_label()} id="p_method">
									{#snippet control(a)}
										<Select id={a.id} name="method" bind:value={pMethod}>
											<option value="automatic">{m.shop_admin_method_automatic()}</option>
											<option value="code">{m.shop_admin_method_code()}</option>
										</Select>
									{/snippet}
								</FormField>
								<FormField label={m.promo_title_th()} id="p_title_th" help={m.shop_discount_title_either()}>
									{#snippet control(a)}
										<TextInput id={a.id} aria-describedby={a.describedBy} name="title_th" maxlength={120} />
									{/snippet}
								</FormField>
								<FormField label={m.promo_title_en()} id="p_title">
									{#snippet control(a)}
										<TextInput id={a.id} name="title" maxlength={120} />
									{/snippet}
								</FormField>
							</div>

							{#if pMethod === 'code'}
								<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
									<FormField label={m.promo_code_kind()} id="p_code_kind">
										{#snippet control(a)}
											<Select id={a.id} name="code_kind" bind:value={codeKind}>
												<option value="shared">{m.promo_codes_shared()}</option>
												<option value="unique">{m.promo_codes_personal()}</option>
											</Select>
										{/snippet}
									</FormField>
									{#if codeKind === 'shared'}
										<FormField label={m.shop_admin_code_label()} id="p_shared" required>
											{#snippet control(a)}
												<TextInput id={a.id} name="shared_code" required maxlength={32} placeholder={m.shop_admin_code_placeholder()} class="font-mono uppercase" />
											{/snippet}
										</FormField>
									{:else}
										{@render numberField('p_cmu', 'code_max_uses', m.promo_code_max_uses(), { min: 1, value: 1 })}
										{@render numberField('p_ced', 'code_expiry_days', m.promo_code_expiry_days(), { min: 1, placeholder: '7' })}
										<FormField label={m.promo_code_bind()} id="p_cb">
											{#snippet control(a)}
												<Select id={a.id} name="code_bind">
													<option value="none">{m.promo_code_bind_none()}</option>
													<option value="email">{m.promo_code_bind_email()}</option>
												</Select>
											{/snippet}
										</FormField>
									{/if}
								</div>
							{/if}

							{#if pType === 'amount_off_products' || pType === 'amount_off_order'}
								<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
									<FormField label={m.shop_admin_kind()} id="p_vk">
										{#snippet control(a)}
											<Select id={a.id} name="value_kind" bind:value={valueKind}>
												<option value="percent">{m.shop_admin_kind_percent()}</option>
												<option value="fixed">{m.shop_admin_kind_fixed()}</option>
											</Select>
										{/snippet}
									</FormField>
									{#if valueKind === 'percent'}
										{@render numberField('p_vp', 'value_percent', m.shop_admin_percent_label(), { min: '0.01', max: 100, step: '0.01', required: true })}
										{@render bahtField('p_cap', 'max_discount_baht', m.promo_max_discount())}
									{:else}
										{@render bahtField('p_vb', 'value_baht', m.shop_admin_amount_off(), true)}
										{#if pType === 'amount_off_products'}
											<CheckboxRow name="each_item" label={m.promo_each_item()} class="self-end" />
										{/if}
									{/if}
								</div>
							{/if}

							{#if pType === 'amount_off_products'}
								{@render targetFields('target', targetScope, (v) => (targetScope = v), m.promo_applies_to())}
								<CheckboxRow name="exclude_on_sale" label={m.promo_exclude_on_sale()} />
							{/if}

							{#if pType === 'buy_x_get_y'}
								<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
									<Stack>
										{@render numberField('p_bq', 'buy_quantity', m.promo_buy_quantity(), { min: 1, required: true, value: 2 })}
										{@render targetFields('buy', buyScope, (v) => (buyScope = v), m.promo_buy_items())}
									</Stack>
									<Stack>
										{@render numberField('p_gq', 'get_quantity', m.promo_get_quantity(), { min: 1, required: true, value: 1 })}
										{@render numberField('p_gp', 'get_percent', m.promo_get_percent(), { min: 1, max: 100, value: 100 })}
										{@render targetFields('get', getScope, (v) => (getScope = v), m.promo_get_items())}
									</Stack>
								</div>
								{@render numberField('p_upo', 'uses_per_order', m.promo_uses_per_order(), { min: 1 })}
							{/if}

							{#if pType === 'gift_with_purchase' || pType === 'free_gift'}
								<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
									<FormField label={m.promo_gift_sku()} help={m.promo_gift_help()} id="p_gs" required>
										{#snippet control(a)}
											<TextInput id={a.id} aria-describedby={a.describedBy} name="gift_sku" required class="font-mono" placeholder="MINI-5ML" />
										{/snippet}
									</FormField>
									{@render numberField('p_gqq', 'gift_quantity', m.promo_gift_quantity(), { min: 1, value: 1 })}
								</div>
								{#if pType === 'gift_with_purchase'}
									{@render targetFields('buy', buyScope, (v) => (buyScope = v), m.promo_gift_when_buying())}
								{/if}
							{/if}

							{#if pType === 'free_shipping'}
								{@render bahtField('p_msb', 'max_shipping_baht', m.promo_max_shipping())}
							{/if}

							{#if pType === 'spend_tiers'}
								<Stack gap="tight">
									{#each [1, 2, 3] as i (i)}
										<div class="grid grid-cols-2 gap-2">
											<TextInput name="tier{i}_min_baht" inputmode="decimal" aria-label={m.promo_tier_min({ n: String(i) })} placeholder={m.promo_tier_min({ n: String(i) })} />
											<TextInput name="tier{i}_off_baht" inputmode="decimal" aria-label={m.promo_tier_off({ n: String(i) })} placeholder={m.promo_tier_off({ n: String(i) })} />
										</div>
									{/each}
								</Stack>
							{/if}

							{#if pType !== 'spend_tiers'}
								<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
									{@render bahtField('p_mins', 'min_subtotal_baht', m.shop_admin_min_order())}
									{@render numberField('p_minq', 'min_quantity', m.promo_min_quantity(), { min: 1 })}
								</div>
							{/if}
						</Section>

						<Section title={m.promo_combines()} description={m.promo_combines_help()}>
							<div class="px-2">
								<CheckboxRow name="combines_product" label={m.promo_class_product()} />
								<CheckboxRow name="combines_order" label={m.promo_class_order()} />
								<CheckboxRow name="combines_shipping" label={m.promo_class_shipping()} />
							</div>
						</Section>

						<Section>
							<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
								{@render numberField('p_mr', 'max_redemptions', m.shop_admin_max_redemptions(), { min: 1 })}
								{@render numberField('p_mpc', 'max_per_customer', m.shop_admin_max_per_customer(), { min: 1 })}
							</div>
							{@render scheduleFields()}
							<div class="flex flex-wrap justify-end gap-2">
								<Button type="button" variant="outline" onclick={() => (createOpen = false)}>{m.shop_admin_cancel()}</Button>
								<Button type="submit" disabled={submitting}>
									{submitting ? m.shop_admin_creating() : m.promo_create()}
								</Button>
							</div>
						</Section>
					</form>
				{:else}
					<form
						method="POST"
						action="?/create"
						use:enhance={() => {
							submitting = true;
							return async ({ update, result }) => {
								await update({ reset: true });
								submitting = false;
								if (result.type === 'success') createOpen = false;
							};
						}}
					>
						<Section>
							<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
								<FormField
									label={m.shop_admin_method_label()}
									id="method"
									help={method === 'automatic' ? m.shop_admin_automatic_hint() : undefined}
								>
									{#snippet control(a)}
										<Select id={a.id} aria-describedby={a.describedBy} name="method" bind:value={method}>
											<option value="code">{m.shop_admin_method_code()}</option>
											<option value="automatic">{m.shop_admin_method_automatic()}</option>
										</Select>
									{/snippet}
								</FormField>
								<FormField label={m.shop_admin_kind()} id="kind">
									{#snippet control(a)}
										<Select id={a.id} name="kind" bind:value={kind}>
											<option value="percent">{m.shop_admin_kind_percent()}</option>
											<option value="fixed_satang">{m.shop_admin_kind_fixed()}</option>
											<!-- Enabled since v3.13's server-priced shipping (#158). -->
											<option value="free_shipping">{m.shop_admin_kind_free_shipping()}</option>
										</Select>
									{/snippet}
								</FormField>
							</div>

							{#if method === 'code'}
								<FormField label={m.shop_admin_code_label()} id="code" required>
									{#snippet control(a)}
										<TextInput id={a.id} name="code" required maxlength={32} placeholder={m.shop_admin_code_placeholder()} width="medium" class="font-mono uppercase" />
									{/snippet}
								</FormField>
							{/if}

							{#if kind === 'percent'}
								{@render numberField('value_percent', 'value_percent', m.shop_admin_percent_label(), { min: '0.01', max: 100, step: '0.01', required: true })}
							{:else if kind === 'fixed_satang'}
								{@render bahtField('value_baht', 'value_baht', m.shop_admin_amount_off(), true)}
							{/if}

							{@render scheduleFields()}

							<!-- One column on phones so a long Thai label never pushes
							     its field out of line with the others. -->
							<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-3">
								{@render numberField('max_redemptions', 'max_redemptions', m.shop_admin_max_redemptions(), { min: 0 })}
								{@render numberField('max_per_customer', 'max_per_customer', m.shop_admin_max_per_customer(), { min: 0 })}
								{@render bahtField('min_order_baht', 'min_order_baht', m.shop_admin_min_order())}
							</div>

							<FormField label={m.shop_admin_description_internal()} id="description" optional>
								{#snippet control(a)}
									<TextInput id={a.id} name="description" maxlength={200} />
								{/snippet}
							</FormField>

							<div class="flex flex-wrap justify-end gap-2">
								<Button type="button" variant="outline" onclick={() => (createOpen = false)}>{m.shop_admin_cancel()}</Button>
								<Button type="submit" disabled={submitting}>
									{submitting ? m.shop_admin_creating() : m.shop_admin_create_code()}
								</Button>
							</div>
						</Section>
					</form>
				{/if}
			</Card>
		{/if}

		<Card title={m.shop_admin_existing_codes({ count: String(data.codes.length) })} flush>
			{#if data.codes.length === 0}
				<p class="type-body ink-subdued px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
					{m.shop_admin_no_codes()}
				</p>
			{:else}
				<div class="hidden md:block">
					<DataTable {columns} rows={data.codes} getKey={(c) => c.id} bare />
				</div>
				<!-- Phones: one stacked row per discount, value and status on
				     the first line and the on/off action under it, all inside
				     the screen instead of past the edge of a wide table. -->
				<div class="md:hidden">
					<List label={m.shop_admin_discounts()}>
						{#each data.codes as c (c.id)}
							<li class="px-[var(--admin-space-card)] py-2">
								<div class="flex items-start gap-3">
									<a
										href={detailHref(c)}
										class="flex min-h-11 min-w-0 flex-1 flex-col justify-center rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									>
										<span class="type-label break-words {c.engineVersion !== 2 && c.method === 'code' ? 'font-mono' : ''}">{nameOf(c)}</span>
										<span class="type-help ink-subdued">
											{typeLabel(c)} · {methodLabel(c)} · {m.shop_admin_col_used()} {usedText(c)}
										</span>
									</a>
									<div class="flex shrink-0 flex-col items-end gap-1 pt-2.5">
										<span class="type-label tabular-nums">{valueText(c)}</span>
										{@render statusCell(c)}
									</div>
								</div>
								{#if c.engineVersion !== 2}
									<div class="mt-1 flex justify-end gap-2">
										{@render toggleForm(c)}
									</div>
								{/if}
							</li>
						{/each}
					</List>
				</div>
			{/if}
		</Card>
	</Stack>
</Page>
