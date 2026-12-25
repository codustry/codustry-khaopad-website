<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { Button, Input, Label } from '$lib/components/ui';
	import { PageShell, PageHeader, StatusBadge } from '$lib/components/admin';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const values = $derived(form && 'values' in form && form.values ? form.values : data.settings);
	let saving = $state(false);
	let savingSlips = $state(false);
	let savingCod = $state(false);
	const baht = (satang: number) => (satang > 0 ? (satang / 100).toFixed(2) : '');
	const PROVIDER_NAMES: Record<string, string> = {
		easyslip: 'EasySlip',
		thunder: 'Thunder',
		slipok: 'SlipOK',
	};
</script>

<svelte:head>
	<title>{m.shop_admin_payments()}</title>
</svelte:head>

<PageShell>
	<PageHeader title={m.shop_admin_payments()} />

	<section
		class="max-w-3xl space-y-4 rounded-lg border border-border p-4"
		aria-labelledby="ppd-heading"
	>
		<div class="flex flex-wrap items-center gap-2">
			<h2 id="ppd-heading" class="text-base font-semibold">{m.shop_ppd_title()}</h2>
			<StatusBadge
				status={data.ready ? 'active' : 'draft'}
				label={data.ready ? m.shop_ppd_status_ready() : m.shop_ppd_status_off()}
				tone={data.ready ? 'success' : 'neutral'}
			/>
		</div>
		<p class="text-sm text-muted-foreground">{m.shop_ppd_intro()}</p>

		<form
			method="POST"
			action="?/save"
			use:enhance={() => {
				saving = true;
				return async ({ update }) => {
					await update({ reset: false });
					saving = false;
				};
			}}
			class="grid gap-4 md:grid-cols-[1fr_auto]"
		>
			<div class="space-y-4">
				<label class="flex items-center gap-2 text-sm">
					<input
						type="checkbox"
						name="enabled"
						checked={values.enabled}
						class="h-4 w-4 accent-primary"
					/>
					{m.shop_ppd_enabled()}
				</label>
				<div class="space-y-1">
					<Label for="promptpayId" class="text-xs">{m.shop_ppd_id()}</Label>
					<Input
						id="promptpayId"
						name="promptpayId"
						inputmode="numeric"
						autocomplete="off"
						maxlength={20}
						value={values.promptpayId}
						aria-describedby="promptpayId-help"
						class="tabular-nums"
					/>
					<p id="promptpayId-help" class="text-xs text-muted-foreground">{m.shop_ppd_id_help()}</p>
				</div>
				<div class="space-y-1">
					<Label for="accountName" class="text-xs">{m.shop_ppd_name()}</Label>
					<Input
						id="accountName"
						name="accountName"
						maxlength={80}
						value={values.accountName}
						aria-describedby="accountName-help"
					/>
					<p id="accountName-help" class="text-xs text-muted-foreground">{m.shop_ppd_name_help()}</p>
				</div>
				<div class="space-y-1">
					<Label for="holdHours" class="text-xs">{m.shop_ppd_hold()}</Label>
					<Input
						id="holdHours"
						name="holdHours"
						type="number"
						min={1}
						max={data.maxHoldHours}
						value={values.holdHours}
						aria-describedby="holdHours-help"
						class="w-28 tabular-nums"
					/>
					<p id="holdHours-help" class="text-xs text-muted-foreground">{m.shop_ppd_hold_help()}</p>
				</div>
				{#if form && 'error' in form && form.error}
					<p role="alert" class="text-sm text-[color:var(--admin-critical-text)]">{form.error}</p>
				{:else if form && 'saved' in form && form.saved}
					<p role="status" class="text-sm text-muted-foreground">{m.shop_ppd_saved()}</p>
				{/if}
				<Button type="submit" size="sm" disabled={saving}>{m.shop_ppd_save()}</Button>
			</div>
			{#if data.preview}
				<figure class="flex flex-col items-center gap-2 md:w-56">
					<img
						src={data.preview}
						alt={m.shop_ppd_alt()}
						width="200"
						height="200"
						class="h-48 w-48 rounded-md border border-border"
					/>
					<figcaption class="text-center text-xs text-muted-foreground">
						{m.shop_ppd_preview()}
					</figcaption>
				</figure>
			{/if}
		</form>
	</section>

	<section
		class="max-w-3xl space-y-4 rounded-lg border border-border p-4"
		aria-labelledby="slips-heading"
	>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 id="slips-heading" class="text-base font-semibold">{m.shop_slip_settings_title()}</h2>
			<a
				href={resolve('/(admin)/admin/shop/payments/slips')}
				class="rounded-sm text-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				{m.shop_slip_queue_link({ count: data.openSlips })}
			</a>
		</div>
		<p class="text-sm text-muted-foreground">{m.shop_slip_settings_intro()}</p>
		<p class="text-sm" role="status">
			{#if data.slipProvider}
				{m.shop_slip_provider_status({ name: PROVIDER_NAMES[data.slipProvider] ?? data.slipProvider })}
			{:else}
				{m.shop_slip_provider_missing()}
			{/if}
		</p>
		{#if !data.slipStorageReady}
			<p role="alert" class="text-sm text-[color:var(--admin-critical-text)]">{m.shop_slip_storage_missing()}</p>
		{/if}
		<form
			method="POST"
			action="?/saveSlips"
			use:enhance={() => {
				savingSlips = true;
				return async ({ update }) => {
					await update({ reset: false });
					savingSlips = false;
				};
			}}
			class="space-y-4"
		>
			<label class="flex items-start gap-2 text-sm">
				<input
					type="checkbox"
					name="uploadsEnabled"
					checked={data.slips.uploadsEnabled}
					class="mt-0.5 h-4 w-4 accent-primary"
				/>
				{m.shop_slip_uploads_enabled()}
			</label>
			<div class="space-y-1">
				<label class="flex items-start gap-2 text-sm">
					<input
						type="checkbox"
						name="autoApprove"
						checked={data.slips.autoApprove}
						aria-describedby="autoApprove-help"
						class="mt-0.5 h-4 w-4 accent-primary"
					/>
					{m.shop_slip_auto_approve()}
				</label>
				<p id="autoApprove-help" class="pl-6 text-xs text-muted-foreground">
					{m.shop_slip_auto_approve_help()}
				</p>
			</div>
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="space-y-1">
					<Label for="retentionDays" class="text-xs">{m.shop_slip_retention()}</Label>
					<Input
						id="retentionDays"
						name="retentionDays"
						type="number"
						min={data.slipLimits.minRetention}
						max={data.slipLimits.maxRetention}
						value={data.slips.retentionDays}
						aria-describedby="retentionDays-help"
						class="w-28 tabular-nums"
					/>
					<p id="retentionDays-help" class="text-xs text-muted-foreground">
						{m.shop_slip_retention_help({
							min: data.slipLimits.minRetention,
							max: data.slipLimits.maxRetention,
						})}
					</p>
				</div>
				<div class="space-y-1">
					<Label for="maxAgeHours" class="text-xs">{m.shop_slip_max_age()}</Label>
					<Input
						id="maxAgeHours"
						name="maxAgeHours"
						type="number"
						min={1}
						max={data.slipLimits.maxAgeHours}
						value={data.slips.maxAgeHours}
						aria-describedby="maxAgeHours-help"
						class="w-28 tabular-nums"
					/>
					<p id="maxAgeHours-help" class="text-xs text-muted-foreground">
						{m.shop_slip_max_age_help()}
					</p>
				</div>
			</div>
			{#if form && 'slipError' in form && form.slipError}
				<p role="alert" class="text-sm text-[color:var(--admin-critical-text)]">{form.slipError}</p>
			{:else if form && 'slipSaved' in form && form.slipSaved}
				<p role="status" class="text-sm text-muted-foreground">{m.shop_ppd_saved()}</p>
			{/if}
			<Button type="submit" size="sm" disabled={savingSlips}>{m.shop_ppd_save()}</Button>
		</form>
	</section>

	<section
		class="max-w-3xl space-y-4 rounded-lg border border-border p-4"
		aria-labelledby="cod-heading"
	>
		<div class="flex flex-wrap items-center justify-between gap-2">
			<h2 id="cod-heading" class="text-base font-semibold">{m.shop_cod_settings_title()}</h2>
			<StatusBadge
				status={data.cod.enabled ? 'active' : 'draft'}
				label={data.cod.enabled ? m.shop_cod_on() : m.shop_cod_off()}
				tone={data.cod.enabled ? 'success' : 'neutral'}
			/>
		</div>
		<p class="text-sm text-muted-foreground">{m.shop_cod_settings_intro()}</p>
		<form
			method="POST"
			action="?/saveCod"
			use:enhance={() => {
				savingCod = true;
				return async ({ update }) => {
					await update({ reset: false });
					savingCod = false;
				};
			}}
			class="space-y-4"
		>
			<label class="flex items-start gap-2 text-sm">
				<input
					type="checkbox"
					name="enabled"
					checked={data.cod.enabled}
					class="mt-0.5 h-4 w-4 accent-primary"
				/>
				{m.shop_cod_enabled()}
			</label>
			<div class="grid gap-4 sm:grid-cols-2">
				<div class="space-y-1">
					<Label for="codFee" class="text-xs">{m.shop_cod_fee()}</Label>
					<Input
						id="codFee"
						name="fee"
						inputmode="decimal"
						value={baht(data.cod.feeSatang)}
						placeholder="0.00"
						aria-describedby="codFee-help"
						class="w-32 tabular-nums"
					/>
					<p id="codFee-help" class="text-xs text-muted-foreground">{m.shop_cod_fee_help()}</p>
				</div>
				<div class="space-y-1">
					<Label for="codMax" class="text-xs">{m.shop_cod_max()}</Label>
					<Input
						id="codMax"
						name="maxOrder"
						inputmode="decimal"
						value={baht(data.cod.maxOrderSatang)}
						placeholder="0.00"
						aria-describedby="codMax-help"
						class="w-32 tabular-nums"
					/>
					<p id="codMax-help" class="text-xs text-muted-foreground">{m.shop_cod_max_help()}</p>
				</div>
			</div>
			<fieldset class="space-y-2">
				<legend class="text-xs font-medium">{m.shop_cod_zones()}</legend>
				{#if data.shippingZones.length === 0}
					<p class="text-xs text-muted-foreground">{m.shop_cod_zones_none()}</p>
				{:else}
					<p class="text-xs text-muted-foreground">{m.shop_cod_zones_help()}</p>
					<div class="flex flex-wrap gap-x-4 gap-y-2">
						{#each data.shippingZones as zone (zone.id)}
							<label class="flex items-center gap-2 text-sm">
								<input
									type="checkbox"
									name="zones"
									value={zone.id}
									checked={data.cod.allowedZones.includes(zone.id)}
									class="h-4 w-4 accent-primary"
								/>
								{zone.name}
							</label>
						{/each}
					</div>
				{/if}
			</fieldset>
			<p class="text-xs text-muted-foreground">{m.shop_cod_how()}</p>
			{#if form && 'codError' in form && form.codError}
				<p role="alert" class="text-sm text-[color:var(--admin-critical-text)]">{form.codError}</p>
			{:else if form && 'codSaved' in form && form.codSaved}
				<p role="status" class="text-sm text-muted-foreground">{m.shop_ppd_saved()}</p>
			{/if}
			<Button type="submit" size="sm" disabled={savingCod}>{m.shop_ppd_save()}</Button>
		</form>
	</section>
</PageShell>
