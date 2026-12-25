<script lang="ts">
	/**
	 * "Have a discount code?" for the cart and checkout summaries.
	 * POST/DELETE /api/shop/cart/discount, then re-run the page load so the
	 * summary shows the new totals. checkout/start re-validates the code;
	 * this field is convenience, not the authority.
	 */
	import { invalidateAll } from '$app/navigation';
	import { Button, Input } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import {
		discountErrorMessage as errorMessage,
		type AppliedDiscount,
		type AutomaticDiscount
	} from '$lib/shop/discount';

	let {
		discount,
		automatic = null,
		locale
	}: {
		discount: AppliedDiscount | null;
		/** An automatic discount that beats the code; the order gets only one. */
		automatic?: AutomaticDiscount | null;
		locale: string;
	} = $props();

	let open = $state(false);
	let code = $state('');
	let busy = $state(false);
	let message = $state<string | null>(null);
	let isError = $state(false);

	async function apply(event: SubmitEvent) {
		event.preventDefault();
		const value = code.trim();
		if (!value || busy) return;
		busy = true;
		message = null;
		try {
			const res = await fetch('/api/shop/cart/discount', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code: value })
			});
			const body = (await res.json().catch(() => ({}))) as { ok?: boolean; code?: string };
			if (body.ok) {
				code = '';
				isError = false;
				message = m.shop_discount_applied({ code: body.code ?? value });
				await invalidateAll();
			} else {
				isError = true;
				message = errorMessage(res.status === 429 ? 'RATE_LIMITED' : body.code);
			}
		} catch {
			isError = true;
			message = m.shop_discount_err_generic();
		} finally {
			busy = false;
		}
	}

	async function remove() {
		if (busy) return;
		busy = true;
		message = null;
		try {
			await fetch('/api/shop/cart/discount', { method: 'DELETE' });
			isError = false;
			message = m.shop_discount_removed();
			await invalidateAll();
		} finally {
			busy = false;
		}
	}
</script>

<div class="text-sm" data-testid="discount-code">
	{#if automatic}
		<div class="mb-1 flex items-baseline justify-between gap-2" data-testid="automatic-discount">
			<span class="font-medium">{m.shop_discount_automatic()}</span>
			{#if automatic.amountSatang > 0}
				<span class="tabular-nums">−{formatSatang(automatic.amountSatang as Satang, locale === 'th' ? 'th' : 'en')}</span>
			{:else if automatic.freeShipping}
				<span>{m.shop_discount_type_free_shipping()}</span>
			{/if}
		</div>
	{/if}
	{#if discount}
		<!-- Two rows so it fits the narrow checkout summary: label and amount
		     line up with the other summary rows, the code and Remove sit below. -->
		<div class="flex items-baseline justify-between gap-2">
			<span class="font-medium">{m.shop_discount()}</span>
			{#if discount.ok && !automatic && discount.amountSatang > 0}
				<span class="tabular-nums">−{formatSatang(discount.amountSatang as Satang, locale === 'th' ? 'th' : 'en')}</span>
			{/if}
		</div>
		<div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
			<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{discount.code}</span>
			<button
				type="button"
				class="min-h-11 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
				onclick={remove}
				disabled={busy}
			>
				{m.shop_discount_remove()}
			</button>
		</div>
		{#if !discount.ok}
			<p class="mt-1 text-xs text-destructive">{errorMessage(discount.reason)}</p>
		{:else if automatic}
			<p class="mt-1 text-xs text-muted-foreground">{m.shop_discount_superseded()}</p>
		{/if}
	{:else if !open}
		<button
			type="button"
			class="min-h-11 text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
			aria-expanded="false"
			onclick={() => (open = true)}
		>
			{m.shop_discount_have_code()}
		</button>
	{:else}
		<form class="flex gap-2" onsubmit={apply}>
			<label class="sr-only" for="discount-code-input">{m.shop_discount_code_label()}</label>
			<Input
				id="discount-code-input"
				bind:value={code}
				placeholder={m.shop_discount_code_label()}
				autocomplete="off"
				autocapitalize="characters"
				spellcheck={false}
				maxlength={64}
				class="h-11 flex-1 sm:h-9"
			/>
			<Button type="submit" variant="outline" class="h-11 sm:h-9" disabled={busy || !code.trim()}>
				{m.shop_discount_apply()}
			</Button>
		</form>
	{/if}
	<p role="status" aria-live="polite" class="mt-1 text-xs {isError ? 'text-destructive' : 'text-muted-foreground'}">
		{message ?? ''}
	</p>
</div>
