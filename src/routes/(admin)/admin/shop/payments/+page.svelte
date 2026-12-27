<script lang="ts">
	/**
	 * Payments settings: PromptPay, transfer slips and cash on delivery.
	 *
	 * One form and one SaveBar (admin kit). The page used to be three
	 * forms with three black "Save" buttons, so changing a COD fee and a
	 * PromptPay name took two saves and lost one of them if you forgot.
	 * The bar appears once anything changes and posts everything to
	 * `?/save`, which validates every section before writing any.
	 */
	import { onMount } from 'svelte';
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import {
		Badge,
		Banner,
		Card,
		CheckboxRow,
		FormField,
		LinkAction,
		Page,
		SaveBar,
		Section,
		Stack,
		SwitchRow,
		TextInput
	} from '$lib/components/admin/kit';
	import { DirtyState, guardUnsavedChanges, toast } from '$lib/components/admin';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const baht = (satang: number) => (satang > 0 ? (satang / 100).toFixed(2) : '');
	const PROVIDER_NAMES: Record<string, string> = {
		easyslip: 'EasySlip',
		thunder: 'Thunder',
		slipok: 'SlipOK'
	};
	const problems = $derived(form && 'problems' in form ? (form.problems ?? []) : []);
	const problemFor = (section: string) => problems.find((p) => p.section === section)?.message;

	let formEl = $state<HTMLFormElement | null>(null);
	const snapshot = () =>
		formEl ? JSON.stringify([...new FormData(formEl)].map(([k, v]) => [k, String(v)])) : '';
	const dirty = new DirtyState('');
	onMount(() => dirty.reset(snapshot()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_unsaved_changes());
</script>

<svelte:head>
	<title>{m.shop_admin_payments()} — {adminBrand()}</title>
</svelte:head>

<Page title={m.shop_admin_payments()} width="narrow">
	<form
		id="payments-form"
		method="POST"
		action="?/save"
		bind:this={formEl}
		oninput={() => dirty.update(snapshot())}
		onchange={() => dirty.update(snapshot())}
		use:enhance={() => {
			dirty.beginSave();
			return async ({ result, update }) => {
				await update({ reset: false });
				if (result.type === 'success') {
					dirty.commit(snapshot());
					toast.success(m.shop_ppd_saved());
				} else {
					dirty.abortSave();
				}
			};
		}}
	>
		<Stack gap="section">
			{#if problems.length}
				<Banner tone="critical">
					<ul class="list-disc space-y-1 pl-5">
						{#each problems as p (p.section)}<li>{p.message}</li>{/each}
					</ul>
				</Banner>
			{/if}

			<!-- PromptPay -->
			<Card title={m.shop_ppd_title()} description={m.shop_ppd_intro()}>
				{#snippet titleMeta()}
					<Badge
						status={data.ready ? 'active' : 'draft'}
						label={data.ready ? m.shop_ppd_status_ready() : m.shop_ppd_status_off()}
						tone={data.ready ? 'success' : 'neutral'}
					/>
				{/snippet}
				<SwitchRow name="enabled" checked={data.settings.enabled} label={m.shop_ppd_enabled()} />
				<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-[1fr_auto]">
					<Stack>
						<FormField
							label={m.shop_ppd_id()}
							help={m.shop_ppd_id_help()}
							error={problemFor('promptpay')}
						>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									aria-invalid={a.invalid || undefined}
									name="promptpayId"
									inputmode="numeric"
									autocomplete="off"
									maxlength={20}
									value={data.settings.promptpayId}
									width="medium"
									class="tabular-nums"
								/>
							{/snippet}
						</FormField>
						<FormField label={m.shop_ppd_name()} help={m.shop_ppd_name_help()}>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									name="accountName"
									maxlength={80}
									value={data.settings.accountName}
									width="medium"
								/>
							{/snippet}
						</FormField>
						<FormField label={m.shop_ppd_hold()} help={m.shop_ppd_hold_help()}>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									name="holdHours"
									type="number"
									min={1}
									max={data.maxHoldHours}
									value={data.settings.holdHours}
									width="short"
									class="tabular-nums"
								/>
							{/snippet}
						</FormField>
					</Stack>
					{#if data.preview}
						<figure class="flex flex-col items-center gap-2 md:w-48">
							<img
								src={data.preview}
								alt={m.shop_ppd_alt()}
								width="160"
								height="160"
								class="h-40 w-40 rounded-[var(--admin-radius-control)] border border-border"
							/>
							<figcaption class="type-help ink-subdued text-center">{m.shop_ppd_preview()}</figcaption>
						</figure>
					{/if}
				</div>
			</Card>

			<!-- Transfer slips -->
			<Card title={m.shop_slip_settings_title()} description={m.shop_slip_settings_intro()}>
				{#snippet action()}
					<LinkAction href={resolve('/(admin)/admin/shop/payments/slips')}>
						{m.shop_slip_queue_link({ count: data.openSlips })}
					</LinkAction>
				{/snippet}
				<p class="type-body" role="status">
					{#if data.slipProvider}
						{m.shop_slip_provider_status({
							name: PROVIDER_NAMES[data.slipProvider] ?? data.slipProvider
						})}
					{:else}
						{m.shop_slip_provider_missing()}
					{/if}
				</p>
				{#if !data.slipStorageReady}
					<Banner tone="critical">{m.shop_slip_storage_missing()}</Banner>
				{/if}
				<Stack gap="tight">
					<SwitchRow
						name="uploadsEnabled"
						checked={data.slips.uploadsEnabled}
						label={m.shop_slip_uploads_enabled()}
					/>
					<SwitchRow
						name="autoApprove"
						checked={data.slips.autoApprove}
						label={m.shop_slip_auto_approve()}
						description={m.shop_slip_auto_approve_help()}
					/>
				</Stack>
				<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2 [&>*]:min-w-0">
					<FormField
						label={m.shop_slip_retention()}
						help={m.shop_slip_retention_help({
							min: data.slipLimits.minRetention,
							max: data.slipLimits.maxRetention
						})}
						error={problemFor('slips')}
					>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								aria-describedby={a.describedBy}
								aria-invalid={a.invalid || undefined}
								name="retentionDays"
								type="number"
								min={data.slipLimits.minRetention}
								max={data.slipLimits.maxRetention}
								value={data.slips.retentionDays}
								width="short"
								class="tabular-nums"
							/>
						{/snippet}
					</FormField>
					<FormField label={m.shop_slip_max_age()} help={m.shop_slip_max_age_help()}>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								aria-describedby={a.describedBy}
								name="maxAgeHours"
								type="number"
								min={1}
								max={data.slipLimits.maxAgeHours}
								value={data.slips.maxAgeHours}
								width="short"
								class="tabular-nums"
							/>
						{/snippet}
					</FormField>
				</div>
			</Card>

			<!-- Cash on delivery -->
			<Card title={m.shop_cod_settings_title()} description={m.shop_cod_settings_intro()} flush>
				{#snippet titleMeta()}
					<Badge
						status={data.cod.enabled ? 'active' : 'draft'}
						label={data.cod.enabled ? m.shop_cod_on() : m.shop_cod_off()}
						tone={data.cod.enabled ? 'success' : 'neutral'}
					/>
				{/snippet}
				<Section>
					<SwitchRow name="codEnabled" checked={data.cod.enabled} label={m.shop_cod_enabled()} />
					<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2 [&>*]:min-w-0">
						<FormField
							label={m.shop_cod_fee()}
							help={m.shop_cod_fee_help()}
							error={problemFor('cod')}
						>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									aria-invalid={a.invalid || undefined}
									name="codFee"
									inputmode="decimal"
									value={baht(data.cod.feeSatang)}
									placeholder="0.00"
									prefix="฿"
									width="short"
									class="tabular-nums"
								/>
							{/snippet}
						</FormField>
						<FormField label={m.shop_cod_max()} help={m.shop_cod_max_help()}>
							{#snippet control(a)}
								<TextInput
									id={a.id}
									aria-describedby={a.describedBy}
									name="codMaxOrder"
									inputmode="decimal"
									value={baht(data.cod.maxOrderSatang)}
									placeholder="0.00"
									prefix="฿"
									width="short"
									class="tabular-nums"
								/>
							{/snippet}
						</FormField>
					</div>
				</Section>
				<Section title={m.shop_cod_zones()}>
					<fieldset class="min-w-0">
						<legend class="sr-only">{m.shop_cod_zones()}</legend>
						{#if data.shippingZones.length === 0}
							<p class="type-help ink-subdued">{m.shop_cod_zones_none()}</p>
						{:else}
							<p class="type-help ink-subdued mb-2">{m.shop_cod_zones_help()}</p>
							<div class="grid gap-x-6 sm:grid-cols-2">
								{#each data.shippingZones as zone (zone.id)}
									<CheckboxRow
										name="codZones"
										value={zone.id}
										checked={data.cod.allowedZones.includes(zone.id)}
										label={zone.name}
									/>
								{/each}
							</div>
						{/if}
					</fieldset>
					<p class="type-help ink-subdued">{m.shop_cod_how()}</p>
				</Section>
			</Card>
		</Stack>

		<SaveBar dirty={dirty.dirty} saving={dirty.saving} formId="payments-form" />
	</form>
</Page>
