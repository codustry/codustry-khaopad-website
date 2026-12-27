<script lang="ts">
	/**
	 * Discount codes and automatic discounts for the cart and checkout
	 * summaries. Up to three codes; the promotions engine decides which of
	 * them (and which automatic discounts) combine, and every amount shown
	 * comes from the server's `CartSummary`. POST/DELETE
	 * /api/shop/cart/discount, then re-run the page load (and the checkout
	 * summary via `onchange`) so the totals follow.
	 */
	import { invalidateAll } from '$app/navigation';
	import { Button, Input } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import {
		MAX_CART_CODES,
		discountErrorMessage as errorMessage,
		discountTitle,
		type CartSummary,
		type DiscountView
	} from '$lib/shop/discount';

	let {
		summary,
		locale,
		onchange
	}: {
		summary: CartSummary | null;
		locale: string;
		/** Called after a code is added or removed (checkout re-prices). */
		onchange?: () => void | Promise<void>;
	} = $props();

	const loc = $derived(locale === 'th' ? 'th' : 'en');
	let open = $state(false);
	let code = $state('');
	let busy = $state(false);
	let message = $state<string | null>(null);
	let isError = $state(false);

	const codes = $derived(summary?.codes ?? []);
	const automatics = $derived((summary?.discounts ?? []).filter((d) => d.automatic));
	const canAdd = $derived(codes.length < MAX_CART_CODES);

	function discountFor(c: string): DiscountView | undefined {
		return summary?.discounts.find((d) => d.code === c);
	}
	const total = (d: DiscountView) => d.amountSatang + d.shippingSatang;
	const softReason = (r: string) => r === 'BETTER_DISCOUNT_APPLIED' || r === 'NOT_COMBINABLE';

	async function refresh() {
		await invalidateAll();
		await onchange?.();
	}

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
				open = false;
				isError = false;
				message = m.shop_discount_applied({ code: body.code ?? value });
				await refresh();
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

	async function remove(c: string) {
		if (busy) return;
		busy = true;
		message = null;
		try {
			await fetch('/api/shop/cart/discount', {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ code: c })
			});
			isError = false;
			message = m.shop_discount_removed();
			await refresh();
		} finally {
			busy = false;
		}
	}
</script>

<div class="text-sm" data-testid="discount-code">
	{#each automatics as d (d.id)}
		<div class="mb-1 flex items-baseline justify-between gap-2" data-testid="automatic-discount">
			<span class="font-medium">{discountTitle(d, locale) ?? m.shop_discount_automatic()}</span>
			{#if total(d) > 0}
				<span class="tabular-nums">−{formatSatang(total(d) as Satang, loc)}</span>
			{:else if d.gift}
				<span>{m.shop_free_gift()}</span>
			{:else if d.freeShipping}
				<span>{m.shop_discount_type_free_shipping()}</span>
			{/if}
		</div>
	{/each}

	{#each codes as c (c.code)}
		{@const d = c.ok ? discountFor(c.code) : undefined}
		<div class="mb-2" data-testid="discount-code-row">
			<div class="flex items-baseline justify-between gap-2">
				<span class="font-medium">{(d && discountTitle(d, locale)) ?? m.shop_discount()}</span>
				{#if d && total(d) > 0}
					<span class="tabular-nums">−{formatSatang(total(d) as Satang, loc)}</span>
				{:else if c.ok && c.gift}
					<span>{m.shop_free_gift()}</span>
				{:else if c.ok && c.freeShipping}
					<span>{m.shop_discount_type_free_shipping()}</span>
				{/if}
			</div>
			<div class="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1">
				<span class="rounded bg-muted px-1.5 py-0.5 font-mono text-xs">{c.code}</span>
				<button
					type="button"
					class="min-h-11 min-w-11 px-2 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0 sm:min-w-0 sm:px-0"
					onclick={() => remove(c.code)}
					disabled={busy}
					aria-label="{m.shop_discount_remove()} {c.code}"
				>
					{m.shop_discount_remove()}
				</button>
			</div>
			{#if !c.ok}
				<p class="mt-1 text-xs {softReason(c.reason) ? 'text-muted-foreground' : 'text-destructive'}">
					{errorMessage(c.reason)}
				</p>
			{:else if c.gift}
				<p class="mt-1 text-xs text-muted-foreground">{m.shop_discount_gift_added()}</p>
			{/if}
		</div>
	{/each}

	{#if canAdd}
		{#if !open}
			<button
				type="button"
				class="min-h-11 text-muted-foreground underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-0"
				aria-expanded="false"
				onclick={() => (open = true)}
			>
				{codes.length > 0 ? m.shop_discount_add_another() : m.shop_discount_have_code()}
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
	{/if}
	<p role="status" aria-live="polite" class="mt-1 text-xs {isError ? 'text-destructive' : 'text-muted-foreground'}">
		{message ?? ''}
	</p>
</div>
