<script lang="ts">
	/**
	 * Staff "Record payment" (PR 4): money that arrived outside a gateway
	 * (direct PromptPay, bank transfer, cash). The server is the authority
	 * (admin+, exact total, pending only, one payment per form nonce);
	 * this form only collects the facts and asks for confirmation.
	 */
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { Banknote } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import * as m from '$lib/paraglide/messages';
	import { confirmAction } from '$lib/components/admin/confirm.svelte';

	let {
		orderNumber,
		totalSatang,
		nonce,
		defaultMethod = 'bank_transfer',
		allowCod = false,
		error = null,
	}: {
		orderNumber: string;
		totalSatang: number;
		nonce: string;
		defaultMethod?: string;
		/** PR 7: a COD order also offers "cash on delivery collected". */
		allowCod?: boolean;
		error?: string | null;
	} = $props();

	const METHODS = $derived<Array<[string, () => string]>>([
		...(allowCod ? [['cod', m.shop_pay_method_cod] as [string, () => string]] : []),
		['bank_transfer', m.shop_pay_method_bank_transfer],
		['promptpay', m.shop_pay_method_promptpay],
		['cash', m.shop_pay_method_cash],
		['other', m.shop_pay_method_other],
	]);
	const totalLabel = $derived(formatSatang(totalSatang as Satang));

	let formEl = $state<HTMLFormElement | null>(null);
	let confirmed = false;
	async function askThenSubmit() {
		const ok = await confirmAction({
			title: m.shop_record_confirm({ amount: totalLabel, number: orderNumber }),
			body: m.shop_record_help(),
			confirmLabel: m.shop_record_submit(),
		});
		if (!ok || !formEl) return;
		confirmed = true;
		formEl.requestSubmit();
	}
</script>

<details class="w-full" open={!!error}>
	<summary
		class="inline-flex cursor-pointer list-none items-center gap-2 rounded-md border border-input bg-background px-3 py-1.5 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden"
	>
		<Banknote class="h-3.5 w-3.5" aria-hidden="true" />
		{m.shop_record_title()}
	</summary>
	<form
		method="POST"
		action="?/recordPayment"
		bind:this={formEl}
		use:enhance={({ cancel }) => {
			// confirmAction is async and enhance must decide now: cancel,
			// ask, then resubmit once confirmed.
			if (!confirmed) {
				cancel();
				void askThenSubmit();
				return;
			}
			confirmed = false;
			return async ({ result, update }) => {
				// Apply the result without the implicit reload, then reload the
				// page data exactly once and explicitly: the Payments card, the
				// order header and the lifecycle actions all come from it, so a
				// recorded payment shows at once (never only after a refresh).
				await update({ invalidateAll: false });
				if (result.type === 'success' || result.type === 'failure') {
					await invalidateAll();
				}
			};
		}}
		class="mt-3 space-y-3 rounded-md border border-input bg-muted/30 p-3"
	>
		<input type="hidden" name="nonce" value={nonce} />
		<p class="text-xs text-muted-foreground">{m.shop_record_help()}</p>
		<div class="grid gap-3 sm:grid-cols-2">
			<div class="space-y-1">
				<Label for="record-method" class="text-xs">{m.shop_record_method()}</Label>
				<select
					id="record-method"
					name="method"
					value={defaultMethod}
					class="w-full rounded-md border border-input bg-background px-2 py-1.5 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
				>
					{#each METHODS as [value, label] (value)}
						<option {value}>{label()}</option>
					{/each}
				</select>
			</div>
			<div class="space-y-1">
				<Label for="record-amount" class="text-xs">{m.shop_record_amount()}</Label>
				<Input
					id="record-amount"
					name="amount"
					inputmode="decimal"
					required
					value={(totalSatang / 100).toFixed(2)}
					aria-describedby="record-amount-help"
					class="tabular-nums"
				/>
				<p id="record-amount-help" class="text-xs text-muted-foreground">
					{m.shop_record_amount_help({ total: totalLabel })}
				</p>
			</div>
			<div class="space-y-1">
				<Label for="record-reference" class="text-xs">{m.shop_record_reference()}</Label>
				<Input
					id="record-reference"
					name="reference"
					maxlength={100}
					placeholder={m.shop_record_reference_placeholder()}
				/>
			</div>
			<div class="space-y-1">
				<Label for="record-note" class="text-xs">{m.shop_record_note()}</Label>
				<Input id="record-note" name="note" maxlength={500} />
			</div>
		</div>
		{#if error}
			<p role="alert" class="text-xs text-[color:var(--admin-critical-text)]">{error}</p>
		{/if}
		<div class="flex justify-end">
			<Button type="submit" size="sm">{m.shop_record_submit()}</Button>
		</div>
	</form>
</details>
