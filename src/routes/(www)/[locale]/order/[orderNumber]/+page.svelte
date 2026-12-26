<script lang="ts">
	import { onMount } from 'svelte';
	import { page } from '$app/state';
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import {
		Package,
		CheckCircle2,
		Clock,
		LoaderCircle,
		Truck,
		Undo2,
		ArrowRight,
		Landmark,
		Banknote,
		Copy,
		Check,
		Download,
	} from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { localePath, toLocale } from '$lib/i18n';
	import { orderStatusLabel } from '$lib/shop/order-status';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import { formatDateTime } from '$lib/i18n/format';
	import { countryName } from '$lib/shop/countries';
	import { payErrorMessage } from '$lib/shop/pay-errors';
	import {
		formatPromptpayId,
		promptpayIdDigits,
		qrToPngBlob,
		transferAmount,
	} from '$lib/shop/promptpay-display';
	import { catalogItemId, purchaseEventId, satangToMajor, trackPixel } from '$lib/marketing/pixels';
	import type { PageData, ActionData } from './$types';
	import SlipUpload from './SlipUpload.svelte';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const order = $derived(data.order);
	const locale = $derived(toLocale(page.params.locale ?? 'en'));
	// C10 — return-state labels, localized.
	const returnStateLabel = $derived(
		data.activeReturn
			? ({
					requested: m.shop_return_status_requested(),
					approved: m.shop_return_status_approved(),
					received: m.shop_return_status_received(),
					refunded: m.shop_return_status_refunded(),
					rejected: m.shop_return_status_rejected(),
				}[data.activeReturn.state] ?? data.activeReturn.state)
			: null,
	);
	let submittingReturn = $state(false);
	// Shared with the account page's order history — see
	// $lib/shop/order-status.
	const statusLabel = $derived(orderStatusLabel(order.status));

	// ── Payment recovery (#157) ─────────────────────────────────────
	// The ?payment= query param is a UI HINT ONLY — it never carries
	// authority over payment state. Only the server writes `paid` (the
	// webhook, or the status check asking Beam); the hint merely selects which
	// PENDING presentation to show: `returned` → "confirming" spinner
	// + polling, `failed`/`cancelled`/absent → retry button.
	const paymentHint = $derived(page.url.searchParams.get('payment'));

	const POLL_INTERVAL_MS = 3000;
	const POLL_MAX_MS = 120000; // ~2 min, then fall back to pending + retry

	let confirming = $state(false);
	let pollTimedOut = $state(false);
	let retrying = $state(false);
	let retryError = $state<string | null>(null);
	// Money in the page locale, the same "฿759.00" as cart and checkout
	// (v5.1 SF-04: lines used to read "THB 759.00").
	const money = (satang: number) => formatSatang(satang as Satang, locale);

	// ── Direct PromptPay on the same phone (v5.1 SF-13) ─────────────
	// A phone cannot scan its own screen: offer the ID and amount to copy
	// and the QR as an image to open in a bank app.
	let copied = $state<'id' | 'amount' | null>(null);
	let copyTimer: ReturnType<typeof setTimeout> | null = null;
	async function copyText(kind: 'id' | 'amount', text: string) {
		try {
			await navigator.clipboard.writeText(text);
			copied = kind;
			if (copyTimer) clearTimeout(copyTimer);
			copyTimer = setTimeout(() => (copied = null), 2000);
		} catch {
			/* clipboard blocked: the text stays visible to type in */
		}
	}
	let savingQr = $state(false);
	async function saveQr(image: string) {
		savingQr = true;
		const name = `promptpay-${order.orderNumber}.png`;
		try {
			const blob = await qrToPngBlob(image);
			const file = new File([blob], name, { type: 'image/png' });
			// Phones: the share sheet offers "Save image", which lands in the
			// photo library a bank app reads QR codes from.
			if (navigator.canShare?.({ files: [file] })) {
				await navigator.share({ files: [file] });
				return;
			}
			const url = URL.createObjectURL(blob);
			const a = document.createElement('a');
			a.href = url;
			a.download = name;
			a.click();
			setTimeout(() => URL.revokeObjectURL(url), 1000);
		} catch {
			/* share cancelled or canvas unavailable: nothing to undo */
		} finally {
			savingQr = false;
		}
	}

	// Consent-gated purchase pixel, once per order per browser. The event
	// id is shared with the server-side conversion, so ad platforms that
	// receive both count the purchase once.
	$effect(() => {
		if (!order.paidAt || order.status === 'pending' || order.status === 'cancelled') return;
		const key = `kp_px_purchase_${order.orderNumber}`;
		try {
			if (localStorage.getItem(key)) return;
			localStorage.setItem(key, '1');
		} catch {
			/* storage blocked: platform-side dedup still applies */
		}
		trackPixel(
			'purchase',
			{
				currency: 'THB',
				value: satangToMajor(order.totalSatang),
				transactionId: order.orderNumber,
				items: order.items.map((i) => ({
					id: catalogItemId({ sku: i.skuSnapshot, id: i.variantId ?? i.id }),
					name: i.titleSnapshot,
					price: satangToMajor(i.priceSnapshotSatang),
					quantity: i.quantity,
				})),
			},
			purchaseEventId(order.orderNumber),
		);
	});

	onMount(() => {
		// Poll ONLY on the ?payment=returned arrival — a plain pending
		// visit gets the retry button immediately, no background traffic.
		if (order.status !== 'pending' || paymentHint !== 'returned') return;
		confirming = true;
		const startedAt = Date.now();
		const timer = setInterval(async () => {
			try {
				// Status-only endpoint. The email header proves access the way
				// ?email= does, which lets the server also ask Beam directly
				// (#218) — so a missing webhook no longer strands this page.
				const res = await fetch(`/api/shop/order/${order.orderNumber}/status`, {
					headers: { 'x-order-email': order.email },
				});
				const body = (await res.json()) as {
					ok: boolean;
					status?: string;
					charge?: 'pending' | 'failed';
				};
				if (body.ok && body.status && body.status !== 'pending') {
					clearInterval(timer);
					confirming = false;
					// Re-run the load — the order is settled, so the reload
					// renders the paid view (and clears the cart cookie).
					await invalidateAll();
					return;
				}
				if (body.charge === 'failed') {
					// Beam says this payment didn't go through: offer the retry
					// now instead of "confirming" until the 2-minute cap.
					clearInterval(timer);
					confirming = false;
					pollTimedOut = true;
					return;
				}
			} catch {
				/* transient network error — keep polling until the cap */
			}
			if (Date.now() - startedAt > POLL_MAX_MS) {
				clearInterval(timer);
				confirming = false;
				pollTimedOut = true;
			}
		}, POLL_INTERVAL_MS);
		return () => clearInterval(timer);
	});

	async function retryPayment() {
		retrying = true;
		retryError = null;
		try {
			// Pay-by-orderNumber (#157): the page never holds the internal
			// order id, only the number in its URL.
			const res = await fetch('/api/shop/checkout/pay', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				// The email proves access for a guest who arrived via the
				// receipt link rather than the browser that checked out.
				// `attempt`: every press is a NEW payment link — the first one
				// may be expired, and reusing its idempotency key with a new
				// expiry is refused by Beam (412).
				body: JSON.stringify({
					orderNumber: order.orderNumber,
					email: order.email,
					attempt: crypto.randomUUID().slice(0, 8)
				}),
			});
			const body = (await res.json()) as {
				ok: boolean;
				paymentUrl?: string;
				code?: string;
			};
			if (body.ok && body.paymentUrl) {
				window.location.href = body.paymentUrl;
				return;
			}
			// Localized by code; the server message is for logs (SF-01).
			retryError = payErrorMessage(body.code);
		} catch {
			retryError = m.shop_err_network();
		}
		retrying = false;
	}
</script>

<svelte:head>
	<title>{m.shop_order_title({ number: order.orderNumber })}</title>
	<!-- Order URLs contain order numbers and reveal purchase details to
	     anyone holding the link — the last thing that belongs in an index
	     (#144). -->
	<meta name="robots" content="noindex, follow" />
</svelte:head>

<div class="mx-auto max-w-2xl px-6 py-10">
	<header class="mb-6 flex items-center gap-3">
		<Package class="h-6 w-6 text-muted-foreground" />
		<div>
			<h1 class="text-2xl font-semibold">
				{m.shop_order_title({ number: order.orderNumber })}
			</h1>
			<div class="text-sm text-muted-foreground">{order.email}</div>
		</div>
	</header>

	<div class="mb-6 rounded-lg border border-border bg-muted/50 p-4">
		{#if order.status === 'pending' && confirming}
			<!-- Just back from the payment page — poll until the webhook flips it. -->
			<div class="flex items-center gap-3">
				<LoaderCircle class="h-5 w-5 animate-spin text-amber-600 dark:text-amber-400" />
				<div class="font-medium">{m.shop_confirming_payment()}</div>
			</div>
		{:else}
			<div class="flex items-center gap-3">
				{#if order.status === 'paid' || order.status === 'fulfilled' || order.status === 'delivered'}
					<CheckCircle2 class="h-5 w-5 text-green-600 dark:text-green-400" />
				{:else if order.status === 'pending'}
					<Clock class="h-5 w-5 text-amber-600 dark:text-amber-400" />
				{/if}
				<div>
					<div class="font-medium">{statusLabel}</div>
					{#if order.paidAt}
						<div class="text-xs text-muted-foreground">
							{m.shop_paid_at({ datetime: formatDateTime(order.paidAt, locale) })}
						</div>
					{:else}
						<div class="text-xs text-muted-foreground">
							{m.shop_placed_at({ datetime: formatDateTime(order.createdAt, locale) })}
						</div>
					{/if}
				</div>
			</div>
			{#if order.status === 'pending' && data.isDirectTransfer}
				<!-- Direct PromptPay (PR 4): the shop's own QR. No gateway
				     confirms it; staff record the transfer, so there is no
				     retry button and nothing to poll. Bank-app QR wording
				     (never "scan with your camera"). -->
				<div class="mt-3 space-y-3 border-t border-border pt-3">
					{#if data.directTransfer}
						<div class="flex flex-col items-center gap-2 text-center">
							<p class="flex items-center gap-2 text-sm font-medium">
								<Landmark class="h-4 w-4" aria-hidden="true" />
								{m.shop_ppd_scan_title()}
							</p>
							<img
								src={data.directTransfer.image}
								alt={m.shop_ppd_alt()}
								width="224"
								height="224"
								class="h-56 w-56 rounded-md border border-border bg-white p-2"
							/>
							<p class="text-sm">
								{m.shop_ppd_pay_to({ name: data.directTransfer.accountName })}
							</p>
							<p class="text-base font-semibold tabular-nums">
								{m.shop_ppd_amount({
									amount: money(data.directTransfer.amountSatang),
								})}
							</p>
							<Button
								variant="outline"
								class="h-11 w-full sm:w-auto"
								onclick={() => data.directTransfer && saveQr(data.directTransfer.image)}
								disabled={savingQr}
								data-testid="ppd-save-qr"
							>
								<Download class="h-4 w-4" aria-hidden="true" />
								{m.shop_ppd_save_qr()}
							</Button>
						</div>
						<!-- Same-phone payment: copy the ID and the amount into a
						     bank app's PromptPay transfer. -->
						<dl class="divide-y divide-border rounded-md border border-border bg-background text-sm">
							{#if data.directTransfer.promptpayId}
								<div class="flex items-center justify-between gap-3 px-3 py-1">
									<div class="min-w-0">
										<dt class="text-xs text-muted-foreground">{m.shop_ppd_id_label()}</dt>
										<dd class="font-medium tabular-nums">{formatPromptpayId(data.directTransfer.promptpayId)}</dd>
									</div>
									<Button
										variant="ghost"
										class="h-11 shrink-0"
										onclick={() =>
											data.directTransfer &&
											copyText('id', promptpayIdDigits(data.directTransfer.promptpayId))}
										data-testid="ppd-copy-id"
									>
										{#if copied === 'id'}
											<Check class="h-4 w-4" aria-hidden="true" />
											{m.shop_copied()}
										{:else}
											<Copy class="h-4 w-4" aria-hidden="true" />
											{m.shop_copy()}
										{/if}
									</Button>
								</div>
							{/if}
							<div class="flex items-center justify-between gap-3 px-3 py-1">
								<div class="min-w-0">
									<dt class="text-xs text-muted-foreground">{m.shop_ppd_amount_label()}</dt>
									<dd class="font-medium tabular-nums">{money(data.directTransfer.amountSatang)}</dd>
								</div>
								<Button
									variant="ghost"
									class="h-11 shrink-0"
									onclick={() =>
										data.directTransfer &&
										copyText('amount', transferAmount(data.directTransfer.amountSatang))}
									data-testid="ppd-copy-amount"
								>
									{#if copied === 'amount'}
										<Check class="h-4 w-4" aria-hidden="true" />
										{m.shop_copied()}
									{:else}
										<Copy class="h-4 w-4" aria-hidden="true" />
										{m.shop_copy()}
									{/if}
								</Button>
							</div>
						</dl>
					{/if}
					{#if data.slip && (data.slip.canUpload || data.slip.latest)}
						<!-- PR 6: the customer sends their transfer slip here. -->
						<SlipUpload
							canUpload={data.slip.canUpload}
							latest={data.slip.latest}
							payBy={data.slip.payBy}
							accessEmail={data.accessEmail}
							sent={form && 'slipSent' in form ? form.slipSent : null}
							error={form && 'slipError' in form ? form.slipError : null}
						/>
					{:else}
						<div class="rounded-md bg-background px-4 py-3" role="status">
							<p class="text-sm font-medium">{m.shop_ppd_pending()}</p>
							<p class="text-xs text-muted-foreground">{m.shop_ppd_pending_note()}</p>
						</div>
					{/if}
				</div>
			{:else if order.status === 'pending' && data.isCod}
				<!-- PR 7: cash on delivery. Nothing to pay online and no retry:
				     the courier collects; staff or the back office record it. -->
				<div class="mt-3 border-t border-border pt-3">
					<div class="flex gap-3 rounded-md bg-background px-4 py-3" role="status">
						<Banknote class="mt-0.5 h-5 w-5 shrink-0" aria-hidden="true" />
						<div>
							<p class="text-sm font-medium">{m.shop_cod_customer_title()}</p>
							<p class="text-sm">
								{m.shop_cod_customer_amount({
									amount: money(order.totalSatang),
								})}
							</p>
							<p class="text-xs text-muted-foreground">{m.shop_cod_customer_note()}</p>
						</div>
					</div>
				</div>
			{:else if order.status === 'pending'}
				<!-- Pending without an active confirmation poll: offer recovery. -->
				<div class="mt-3 space-y-2 border-t border-border pt-3">
					{#if pollTimedOut}
						<p class="text-sm text-muted-foreground">
							{m.shop_payment_not_confirmed_yet()}
						</p>
					{:else if paymentHint === 'failed' || paymentHint === 'cancelled'}
						<p class="text-sm text-muted-foreground">
							{m.shop_payment_failed_try_again()}
						</p>
					{/if}
					<Button onclick={retryPayment} disabled={retrying}>
						{retrying ? m.shop_processing() : m.shop_complete_payment()}
					</Button>
					{#if retryError}
						<div
							class="rounded-md border border-destructive/50 bg-destructive/10 p-3 text-sm text-destructive"
						>
							{retryError}
						</div>
					{/if}
				</div>
			{/if}
		{/if}
	</div>

	{#if data.fulfillment && (data.fulfillment.carrierLabel || data.fulfillment.trackingNumber)}
		<!-- C1: carrier + tracking for shipped orders -->
		<section class="mb-6 rounded-lg border border-border p-4 text-sm">
			<div class="flex items-center gap-3">
				<Truck class="h-5 w-5 text-muted-foreground" />
				<div class="min-w-0 flex-1">
					<div class="font-medium">{m.shop_shipment()}</div>
					<div class="text-muted-foreground">
						{#if data.fulfillment.carrierLabel}
							{data.fulfillment.carrierLabel}
						{/if}
						{#if data.fulfillment.trackingNumber}
							{#if data.fulfillment.carrierLabel}·{/if}
							<span class="tabular-nums">{data.fulfillment.trackingNumber}</span>
						{/if}
					</div>
				</div>
				{#if data.fulfillment.trackingUrl}
					<a
						href={data.fulfillment.trackingUrl}
						target="_blank"
						rel="noopener noreferrer"
						class="shrink-0 rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted"
					>
						{m.shop_track_package()}
					</a>
				{/if}
			</div>
		</section>
	{/if}

	<section class="mb-6 space-y-4 rounded-lg border border-border p-4">
		<h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
			{m.shop_items()}
		</h2>
		<ul class="divide-y divide-border">
			{#each order.items as item (item.id)}
				<li class="flex gap-4 py-3 text-sm">
					<div class="flex-1 min-w-0">
						<!-- Text stays the historical snapshot (what was bought,
						     at the title it was bought under); only the href points
						     at the live product, and only when it still exists. -->
						<div class="font-medium">
							{#if item.productSlug}
								<a
									href={localePath(locale, `/products/${item.productSlug}`)}
									class="hover:underline"
								>
									{item.displayTitle}
								</a>
							{:else}
								{item.displayTitle}
							{/if}
						</div>
						{#if item.skuSnapshot}
							<div class="text-xs text-muted-foreground">
								SKU: {item.skuSnapshot}
							</div>
						{/if}
						<div class="text-xs text-muted-foreground">
							{m.shop_qty_x_price({
								count: item.quantity,
								price: money(item.priceSnapshotSatang),
							})}
						</div>
					</div>
					<div class="text-right tabular-nums">
						{money(item.lineSubtotalSatang)}
					</div>
				</li>
			{/each}
		</ul>
	</section>

	<section class="mb-6 space-y-1 rounded-lg border border-border p-4 text-sm">
		<div class="flex justify-between text-muted-foreground">
			<span>{m.shop_subtotal()}</span>
			<span class="tabular-nums">{money(order.subtotalSatang)}</span>
		</div>
		{#if order.shippingSatang > 0}
			<div class="flex justify-between text-muted-foreground">
				<span>{m.shop_shipping()}</span>
				<span class="tabular-nums">{money(order.shippingSatang)}</span>
			</div>
			{#if (order.codFeeSatang ?? 0) > 0}
				<!-- 0061: shipping above includes the COD fee. -->
				<div class="flex justify-between pl-3 text-xs text-muted-foreground">
					<span>{m.shop_cod_fee_included()}</span>
					<span class="tabular-nums">{money(order.codFeeSatang)}</span>
				</div>
			{/if}
		{/if}
		{#if order.taxSatang > 0}
			<div class="flex justify-between text-muted-foreground">
				<span>{m.shop_tax()}</span>
				<span class="tabular-nums">{money(order.taxSatang)}</span>
			</div>
		{/if}
		{#if order.discountSatang > 0}
			<div class="flex justify-between text-muted-foreground">
				<span>{m.shop_discount()}</span>
				<span class="tabular-nums">-{money(order.discountSatang)}</span>
			</div>
		{/if}
		<div class="flex justify-between border-t border-border pt-2 font-semibold">
			<span>{m.shop_total()}</span>
			<span class="tabular-nums">{money(order.totalSatang)}</span>
		</div>
	</section>

	{#if data.activeReturn || data.canRequestReturn || form?.returnRequested}
		<!-- C10: return status / request form -->
		<section class="mb-6 space-y-3 rounded-lg border border-border p-4 text-sm">
			<h2 class="flex items-center gap-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
				<Undo2 class="h-4 w-4" />
				{m.shop_return_title()}
			</h2>
			{#if form?.returnRequested}
				<p class="rounded-md border border-green-600/50 bg-green-100 p-3 text-green-800 dark:bg-green-500/15 dark:text-green-300">
					{m.shop_return_requested_ok()}
				</p>
			{:else if data.activeReturn}
				<p class="text-muted-foreground">
					{m.shop_return_current_status({ status: returnStateLabel ?? data.activeReturn.state })}
				</p>
			{:else if data.canRequestReturn}
				<form
					method="POST"
					action="?/requestReturn"
					use:enhance={() => {
						submittingReturn = true;
						return async ({ update }) => {
							await update();
							submittingReturn = false;
						};
					}}
					class="space-y-2"
				>
					<!-- Same possession model as the page itself: order number is
					     in the URL, the email re-proves it server-side. -->
					<input type="hidden" name="email" value={order.email} />
					<label class="block text-muted-foreground" for="return-reason">
						{m.shop_return_reason_label()}
					</label>
					<textarea
						id="return-reason"
						name="reason"
						maxlength={500}
						rows={3}
						class="w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						placeholder={m.shop_return_reason_placeholder()}
					></textarea>
					<Button type="submit" variant="outline" disabled={submittingReturn}>
						{submittingReturn ? m.shop_processing() : m.shop_return_submit()}
					</Button>
					{#if form?.error}
						<p class="text-destructive">{m.shop_return_error()}</p>
					{/if}
				</form>
			{/if}
		</section>
	{/if}

	{#if data.shippingAddress}
		<section class="rounded-lg border border-border p-4 text-sm">
			<h2 class="mb-2 text-sm font-semibold uppercase tracking-wider text-muted-foreground">
				{m.shop_shipping_to()}
			</h2>
			<div class="space-y-1">
				<div>{data.shippingAddress.name}</div>
				<div>{data.shippingAddress.line1}</div>
				{#if data.shippingAddress.line2}
					<div>{data.shippingAddress.line2}</div>
				{/if}
				<div>
					{data.shippingAddress.city}
					{data.shippingAddress.region ?? ''}
					{data.shippingAddress.postalCode}
				</div>
				<div>{countryName(data.shippingAddress.countryCode, locale)}</div>
			</div>
		</section>
	{/if}

	<!-- Checkout dumps the customer here, and this used to be a dead end:
	     no way onward except the browser's back button. -->
	<div class="mt-8 border-t border-border pt-6">
		<a
			href={localePath(locale, '/products')}
			class="inline-flex items-center gap-2 text-sm text-primary hover:underline"
		>
			{m.shop_continue_shopping()}
			<ArrowRight class="h-4 w-4" />
		</a>
	</div>
</div>
