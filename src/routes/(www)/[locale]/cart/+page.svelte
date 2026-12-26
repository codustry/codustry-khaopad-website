<script lang="ts">
	import { invalidate, goto } from '$app/navigation';
	import { page } from '$app/state';
	import { ShoppingCart, Trash2, ArrowRight } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { localePath, toLocale } from '$lib/i18n';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import ShopImage from '$lib/components/shop/ShopImage.svelte';
	import DiscountCodeField from '$lib/components/shop/DiscountCodeField.svelte';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	// This page lives under /[locale]/ (#141): at the old unprefixed URL,
	// Paraglide's `url` strategy resolved every client render to the base
	// locale, so SSR'd Thai flashed and re-hydrated as English. Under the
	// prefix, server and client agree.
	const locale = $derived(toLocale(page.params.locale ?? 'en'));

	let busy = $state(false);
	let qtyError = $state<string | null>(null);

	async function updateQty(cartItemId: string, quantity: number) {
		busy = true;
		qtyError = null;
		try {
			const res = await fetch('/api/shop/cart', {
				method: 'PATCH',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ cartItemId, quantity }),
			});
			if (!res.ok) {
				// The server refuses a quantity above stock (#215), e.g. when
				// stock dropped after this page loaded.
				const body = (await res.json().catch(() => null)) as {
					code?: string;
					available?: number;
					message?: string;
				} | null;
				qtyError =
					body?.code === 'OUT_OF_STOCK'
						? (body.available ?? 0) > 0
							? m.shop_only_n_in_stock({ count: body.available ?? 0 })
							: m.shop_sold_out()
						: (body?.message ?? m.shop_err_network_retry());
			}
			// invalidate() re-runs the cart load (and the layout's badge,
			// which depends on the same key). A location.reload() on top of
			// it only threw away the visitor's scroll position.
			await invalidate('/api/shop/cart');
		} finally {
			busy = false;
		}
	}

	async function remove(cartItemId: string) {
		busy = true;
		try {
			await fetch('/api/shop/cart', {
				method: 'DELETE',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ cartItemId }),
			});
			await invalidate('/api/shop/cart');
		} finally {
			busy = false;
		}
	}

	function proceed() {
		goto(localePath(locale, '/checkout'));
	}
	/** Goods after discounts; shipping and tax come at checkout. */
	const estimateSatang = $derived(
		data.summary ? data.summary.subtotalSatang - data.summary.goodsDiscountSatang : 0,
	);
</script>

<svelte:head>
	<title>{m.shop_cart_head_title()}</title>
	<!-- Funnel pages are utility surfaces — a cart in a SERP is never the
	     right landing page (#144). `follow` keeps product links crawlable. -->
	<meta name="robots" content="noindex, follow" />
</svelte:head>

<div class="mx-auto max-w-3xl px-4 py-8 sm:px-6 sm:py-10">
	<header class="mb-6 flex items-center gap-3">
		<ShoppingCart class="h-6 w-6 text-muted-foreground" />
		<h1 class="text-2xl font-semibold">{m.shop_cart_title()}</h1>
	</header>

	<!--
		Recovery-email link. The GET only offers the restore; the button posts
		it, so a mail scanner prefetching the link cannot use up the
		single-use token before the customer clicks.
	-->
	{#if form?.restoreInvalid || (data.restoreOffer && 'invalid' in data.restoreOffer)}
		<p class="mb-4 rounded-md border border-border bg-muted p-3 text-sm" role="status">
			{m.shop_cart_restore_invalid()}
		</p>
	{:else if data.restoreOffer && 'token' in data.restoreOffer}
		<form
			method="POST"
			action="?/restore"
			class="mb-4 flex flex-wrap items-center gap-3 rounded-md border border-border bg-muted p-3 text-sm"
		>
			<input type="hidden" name="token" value={data.restoreOffer.token} />
			<p class="flex-1">{m.shop_cart_restore_prompt()}</p>
			<Button type="submit" size="sm">{m.shop_cart_restore_button()}</Button>
		</form>
	{/if}

	{#if data.items.length === 0}
		<div class="rounded-lg border border-dashed border-border p-12 text-center">
			<p class="mb-4 text-sm text-muted-foreground">{m.shop_cart_empty()}</p>
			<!--
				The empty-state CTA used to hardcode a demo-catalog product
				URL — a 404 on every real install (#142) — and was then
				pointed at the home page, which lists no products at all.
				/products is the catalog index: it exists everywhere AND
				actually shows something to buy.
			-->
			<a
				href={localePath(locale, '/products')}
				class="inline-flex items-center gap-2 text-sm text-primary hover:underline"
			>
				{m.shop_cart_browse_products()}
				<ArrowRight class="h-4 w-4" />
			</a>
		</div>
	{:else}
		{#if qtyError}
			<p class="mb-4 text-sm text-destructive" role="alert">{qtyError}</p>
		{/if}
		{#if data.priceChanges.length > 0}
			<div class="mb-4 rounded-md border border-amber-500/50 bg-amber-500/10 p-3 text-sm">
				<p class="font-medium text-amber-900 dark:text-amber-200">{m.shop_prices_changed()}</p>
				<ul class="mt-2 text-amber-800 dark:text-amber-300">
					{#each data.priceChanges as pc (pc.id)}
						<li class="text-xs">
							{m.shop_price_was_now({
								title: pc.productTitle,
								was: formatSatang(pc.priceSatangAtAdd as Satang, locale),
								now: formatSatang(pc.currentPriceSatang as Satang, locale),
							})}
						</li>
					{/each}
				</ul>
			</div>
		{/if}

		<ul class="divide-y divide-border rounded-lg border border-border">
			{#each data.items as item (item.id)}
				<!-- v5.1 SF-02: two rows so nothing overflows a 375px phone —
				     thumbnail, title and line total on top; quantity and a
				     44px remove button underneath. -->
				<li class="flex gap-3 p-4 sm:gap-4">
					{#if item.mediaId}
						<!--
							#152: the service has resolved mediaId per line (variant
							image → product featured) since v3.10; the template just
							never rendered it. Empty alt — the adjacent linked title
							is the accessible name, and naming the image twice makes
							screen readers announce every product twice.
						-->
						<a
							href={localePath(locale, `/products/${item.productSlug}`)}
							tabindex="-1"
							aria-hidden="true"
							class="shrink-0"
						>
							<ShopImage
								mediaId={item.mediaId}
								alt=""
								sizes="64px"
								width={64}
								height={64}
								class="h-16 w-16 rounded-md border border-border object-cover"
							/>
						</a>
					{/if}
					<div class="min-w-0 flex-1">
						<div class="flex items-start justify-between gap-3">
							<div class="min-w-0">
								<div class="font-medium">
									<a
										href={localePath(locale, `/products/${item.productSlug}`)}
										class="hover:underline"
									>
										{item.productTitle}
									</a>
								</div>
								{#if item.variantTitle}
									<div class="text-xs text-muted-foreground">
										{item.variantTitle}
									</div>
								{/if}
								<!-- Unit price × quantity, so the line total is legible
								     without mental division (#152). -->
								{#if item.isGift}
									<div class="mt-1 flex flex-wrap items-center gap-2 text-xs">
										<span
											class="rounded bg-primary/10 px-1.5 py-0.5 font-medium text-primary"
											data-testid="gift-badge">{m.shop_free_gift()}</span
										>
										<span class="text-muted-foreground">{m.shop_free_gift_note()}</span>
									</div>
								{:else}
									<div class="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
										{formatSatang(item.priceSatangAtAdd as Satang, locale)} × {item.quantity}
									</div>
								{/if}
								{#if item.availableStock < item.quantity}
									{#if item.sellsWithoutStock}
										<div class="mt-1 text-xs text-muted-foreground">
											{m.shop_preorder_note()}
										</div>
									{:else}
										<div class="mt-1 text-xs text-destructive">
											{m.shop_only_n_in_stock({ count: item.availableStock })}
										</div>
									{/if}
								{/if}
							</div>
							<div class="shrink-0 text-right tabular-nums">
								{#if item.isGift}
									<span class="block text-xs text-muted-foreground line-through">
										{formatSatang((item.priceSatangAtAdd * item.quantity) as Satang, locale)}
									</span>
									<span class="font-medium">{m.shop_free()}</span>
								{:else}
									{formatSatang((item.priceSatangAtAdd * item.quantity) as Satang, locale)}
								{/if}
							</div>
						</div>
						<div class="mt-2 flex items-center justify-between gap-2">
							{#if item.isGift}
								<span class="text-sm tabular-nums text-muted-foreground">×{item.quantity}</span>
							{:else}
								<div class="flex items-center gap-1">
									<!-- At quantity 1 minus removes the line, as shoppers expect. -->
									<button
										type="button"
										onclick={() =>
											item.quantity <= 1 ? remove(item.id) : updateQty(item.id, item.quantity - 1)}
										disabled={busy}
										class="h-11 w-11 rounded-md border border-input hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
										aria-label={item.quantity <= 1 ? m.shop_remove_item() : m.shop_decrease_qty()}
									>
										−
									</button>
									<span class="w-10 text-center tabular-nums">{item.quantity}</span>
									<button
										type="button"
										onclick={() => updateQty(item.id, item.quantity + 1)}
										disabled={busy ||
											(!item.sellsWithoutStock && item.quantity >= item.availableStock)}
										class="h-11 w-11 rounded-md border border-input hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
										aria-label={m.shop_increase_qty()}
									>
										+
									</button>
								</div>
							{/if}
							<button
								type="button"
								onclick={() => remove(item.id)}
								disabled={busy}
								class="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-destructive focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
								aria-label={m.shop_remove_item()}
							>
								<Trash2 class="h-5 w-5" />
							</button>
						</div>
					</div>
				</li>
			{/each}
		</ul>

		<div class="mt-6 flex items-center justify-between border-t border-border pt-4">
			<div class="text-sm text-muted-foreground">
				{data.itemCount === 1
					? m.shop_subtotal_one_item()
					: m.shop_subtotal_n_items({ count: data.itemCount })}
			</div>
			<div class="text-xl font-semibold tabular-nums">
				{formatSatang(data.subtotalSatang as Satang, locale)}
			</div>
		</div>

		<div class="mt-4 flex justify-end">
			<div class="w-full sm:max-w-sm">
				<DiscountCodeField summary={data.summary} {locale} />
				{#if data.summary && data.summary.goodsDiscountSatang > 0}
					<div
						class="mt-3 flex items-baseline justify-between border-t border-border pt-3"
						data-testid="cart-estimated-total"
					>
						<span class="text-sm font-medium">{m.shop_estimated_total()}</span>
						<span class="text-lg font-semibold tabular-nums">
							{formatSatang(estimateSatang as Satang, locale)}
						</span>
					</div>
					<p class="mt-1 text-xs text-muted-foreground">{m.shop_estimated_total_note()}</p>
				{/if}
			</div>
		</div>

		<div class="mt-6 flex justify-end">
			<Button onclick={proceed} disabled={busy}>
				{m.shop_proceed_checkout()}
				<ArrowRight class="ml-2 h-4 w-4" />
			</Button>
		</div>
	{/if}
</div>
