<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { Button, Input, Label } from '$lib/components/ui';
	import { PageShell, PageHeader, StatusBadge } from '$lib/components/admin';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const values = $derived(form && 'values' in form && form.values ? form.values : data.settings);
	let saving = $state(false);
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
					<p role="alert" class="text-sm text-destructive">{form.error}</p>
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
</PageShell>
