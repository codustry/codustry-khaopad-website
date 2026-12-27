<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { toast } from '$lib/components/admin/toast.svelte';
	import {
		Banner,
		Card,
		FormField,
		Page,
		Stack,
		SwitchRow,
		TextInput
	} from '$lib/components/admin/kit';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const c = $derived(data.code);
	let saving = $state(false);

	const ERRORS: Record<string, () => string> = {
		value_percent: m.shop_discount_err_value_percent,
		value_baht: m.shop_discount_err_value_baht,
		date: m.shop_discount_err_date,
		date_order: m.shop_discount_err_date_order,
		limit: m.shop_discount_err_limit,
		min_order: m.shop_discount_err_min_order,
		not_found: m.admin_err_not_found
	};
	const errorText = $derived(
		form && 'error' in form && form.error ? (ERRORS[form.error]?.() ?? m.admin_err_not_found()) : null
	);
	const heading = $derived(c.code ?? m.shop_admin_method_automatic());
</script>

<svelte:head>
	<title>{heading} — {m.shop_admin_discounts()} — {adminBrand()}</title>
</svelte:head>

<Page
	title={heading}
	description={m.shop_discount_edit_fixed()}
	width="narrow"
	backHref={resolve('/(admin)/admin/shop/discounts')}
	backLabel={m.shop_admin_discounts()}
	primaryAction={{
		label: m.admin_save(),
		form: 'discount-edit-form',
		loading: saving,
		loadingLabel: m.admin_saving()
	}}
>
	<form
		id="discount-edit-form"
		method="POST"
		action="?/save"
		use:enhance={() => {
			saving = true;
			return async ({ result, update }) => {
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') toast.success(m.shop_discount_saved());
			};
		}}
	>
		<Stack gap="section">
			{#if errorText}
				<Banner tone="critical">{errorText}</Banner>
			{/if}

			<Card title={m.shop_discount_value()}>
				<Stack>
					<SwitchRow name="active" checked={c.active} label={m.shop_admin_status_active()} />
					{#if c.kind === 'percent'}
						<FormField label={m.shop_admin_percent_label()} id="value_percent" required>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									name="value_percent"
									type="number"
									min={c.valuePercent != null && c.valuePercent < 0.01 ? c.valuePercent : 0.01}
									max="100"
									step="any"
									required
									width="short"
									suffix="%"
									value={c.valuePercent ?? ''}
								/>
							{/snippet}
						</FormField>
					{:else if c.kind === 'fixed_satang'}
						<FormField label={m.shop_admin_amount_off()} id="value_baht" required>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									name="value_baht"
									inputmode="decimal"
									required
									width="short"
									prefix="฿"
									value={c.valueBaht}
								/>
							{/snippet}
						</FormField>
					{:else}
						<p class="type-body">{m.shop_admin_kind_free_shipping()}</p>
					{/if}
				</Stack>
			</Card>

			<Card title={m.shop_discount_schedule()} description={m.shop_discount_schedule_help()}>
				<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
					<FormField label={m.promo_starts()} id="starts_at">
						{#snippet control(a)}
							<TextInput id={a.id} name="starts_at" type="datetime-local" value={c.startsAt} />
						{/snippet}
					</FormField>
					<FormField label={m.promo_ends()} id="ends_at">
						{#snippet control(a)}
							<TextInput id={a.id} name="ends_at" type="datetime-local" value={c.endsAt} />
						{/snippet}
					</FormField>
				</div>
			</Card>

			<Card title={m.shop_discount_limits()}>
				<Stack>
					<FormField label={m.shop_admin_max_redemptions()} id="max_redemptions" optional>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								name="max_redemptions"
								type="number"
								min={c.maxRedemptions === 0 ? 0 : 1}
								width="short"
								value={c.maxRedemptions ?? ''}
							/>
						{/snippet}
					</FormField>
					<FormField label={m.shop_admin_max_per_customer()} id="max_per_customer" optional>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								name="max_per_customer"
								type="number"
								min={c.maxPerCustomer === 0 ? 0 : 1}
								width="short"
								value={c.maxPerCustomer ?? ''}
							/>
						{/snippet}
					</FormField>
					<FormField label={m.shop_admin_min_order()} id="min_order_baht" optional>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								name="min_order_baht"
								inputmode="decimal"
								width="short"
								value={c.minOrderBaht}
							/>
						{/snippet}
					</FormField>
					<FormField label={m.shop_admin_description_internal()} id="description" optional>
						{#snippet control(a)}
							<TextInput id={a.id} name="description" maxlength={200} value={c.description} />
						{/snippet}
					</FormField>
				</Stack>
			</Card>
		</Stack>
	</form>
</Page>
