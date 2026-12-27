<script lang="ts">
	/**
	 * Order detail (benchmark §4.3): a two-column resource page.
	 *
	 * Main: line items (with images) and the fulfilment state, payment
	 * summary with refund, returns, and the timeline with staff comments.
	 * Aside: notes, customer, shipping / billing address, sales channel,
	 * payment risk.
	 *
	 * The header's primary action follows the order's state:
	 *   unpaid           → Copy payment link (+ Cancel order in More)
	 *   paid, unfulfilled → Fulfil items
	 *   fulfilled        → Mark as delivered
	 *   delivered / refunded / cancelled → none (Refund stays secondary)
	 * On phones the same action is a full-width bar above the tab bar.
	 *
	 * Every action posts to the existing server actions; money rules
	 * (refund cap, idempotency, provider capability) stay on the server.
	 */
	import { resolve } from '$app/paths';
	import { deserialize, enhance } from '$app/forms';
	import type { SubmitFunction } from '@sveltejs/kit';
	import {
		Ban,
		Copy,
		ExternalLink,
		Link2,
		Mail,
		MapPin,
		MessageCircle,
		Phone,
		ReceiptText,
		RefreshCw,
		Truck,
		Undo2
	} from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import * as Dialog from '$lib/components/ui/dialog';
	import {
		Page,
		Card,
		ResourceLayout,
		StatusBadge,
		Thumbnail,
		confirmAction,
		submitAction,
		toast,
		type MenuAction
	} from '$lib/components/admin';
	import { statusLabel } from '$lib/components/admin/status-map';
	import { LinkAction } from '$lib/components/admin/kit';
	import * as m from '$lib/paraglide/messages';
	import { lineTitle } from '$lib/shop/variant-label';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatAdminDate, formatDateTime, formatMoney } from '$lib/i18n/format';
	import { CARRIERS, carrierLabel, trackingUrl } from '$plugins/shop/carriers';
	import type { PageData, ActionData } from './$types';
	import PaymentsCard from './PaymentsCard.svelte';
	import RecordPaymentForm from './RecordPaymentForm.svelte';
	import PayLinkForm from './PayLinkForm.svelte';
	import { payLinkHelpKind, primaryActionKind } from './order-actions';
	import { providerLabel } from '$lib/shop/provider-label';
	import { orderEventText } from '$lib/shop/order-event-text';

	let { data, form }: { data: PageData; form: ActionData } = $props();
	const locale = getLocale();
	const money = (satang: number) => formatMoney(satang, locale);

	const order = $derived(data.order);
	type Address = {
		name?: string;
		line1?: string;
		line2?: string | null;
		city?: string;
		region?: string | null;
		postalCode?: string;
		countryCode?: string;
		phone?: string | null;
		entityName?: string | null;
		taxId?: string | null;
		branchCode?: string | null;
	};
	function parseAddress(json: string | null): Address | null {
		if (!json) return null;
		try {
			return JSON.parse(json) as Address;
		} catch {
			return null;
		}
	}
	const shipping = $derived(parseAddress(order.shippingAddressJson));
	const billing = $derived(parseAddress(order.billingAddressJson));
	const billingSame = $derived(
		!billing || JSON.stringify(billing) === JSON.stringify(shipping)
	);
	const addressLines = (a: Address) =>
		[
			a.name,
			a.entityName,
			a.line1,
			a.line2,
			[a.city, a.region, a.postalCode].filter(Boolean).join(' '),
			a.countryCode
		].filter((l): l is string => Boolean(l && String(l).trim()));

	const fulfillment = $derived(data.fulfillment);
	const fulfillmentTrackingUrl = $derived(
		fulfillment ? trackingUrl(fulfillment.carrier, fulfillment.trackingNumber) : null
	);

	// ── State ───────────────────────────────────────────────────────
	const isPending = $derived(order.financialStatus === 'pending');
	const isCancelled = $derived(order.status === 'cancelled');
	// Cash on delivery ships before it is paid (PR 7).
	const canFulfil = $derived(
		order.status === 'paid' || (!!data.cod?.unpaid && order.fulfillmentStatus === 'unfulfilled')
	);
	const canDeliver = $derived(
		order.status === 'fulfilled' || (!!data.cod?.unpaid && order.fulfillmentStatus === 'fulfilled')
	);
	const canRefund = $derived(
		order.paidAt !== null &&
			data.refundableSatang > 0 &&
			Boolean(order.providerChargeId) &&
			data.refundProviderReady
	);
	/** Paid and refundable, but the provider is not set up here. */
	const refundBlocked = $derived(
		order.paidAt !== null &&
			data.refundableSatang > 0 &&
			Boolean(order.providerChargeId) &&
			!data.refundProviderReady
	);
	const itemCount = $derived(order.items.reduce((n, i) => n + i.quantity, 0));

	const channelLabel = (c: string) =>
		c === 'online_store'
			? m.shop_admin_channel_online_store()
			: c.endsWith('_pos') || c === 'pos'
				? m.shop_admin_channel_pos()
				: c;

	const providerName = $derived(providerLabel(order.providerName));

	// ── Navigation ──────────────────────────────────────────────────
	const listHref = $derived(
		`${resolve('/(admin)/admin/shop/orders')}${data.from ? `?${data.from}` : ''}`
	);
	const orderHref = (id: string) =>
		`${resolve('/(admin)/admin/shop/orders/[id]', { id })}${data.from ? `?from=${encodeURIComponent(data.from)}` : ''}`;

	// ── Actions ─────────────────────────────────────────────────────
	let fulfilOpen = $state(false);
	let refundOpen = $state(false);
	let busy = $state(false);

	async function copy(text: string, message: string) {
		try {
			await navigator.clipboard.writeText(text);
			toast.success(message);
		} catch {
			toast.error(m.admin_toast_error());
		}
	}

	// PR 8: the pay link is made on request (audit-logged, valid while the
	// order awaits payment), never rendered up front.
	let createdPayLink = $state<string | null>(null);
	const payLink = $derived(
		form && 'payLink' in form && typeof form.payLink === 'string' ? form.payLink : createdPayLink
	);
	const lineShareHref = $derived(
		payLink
			? `https://line.me/R/msg/text/?${encodeURIComponent(
					m.shop_order_pay_link_message({ number: order.orderNumber, url: payLink })
				)}`
			: null
	);

	/** Header action: make the link in the admin's language and copy it. */
	async function createAndCopyPayLink() {
		const langs = data.payLink?.locales ?? [];
		const fd = new FormData();
		fd.set('locale', langs.includes(locale) ? locale : (langs[0] ?? 'en'));
		const res = await fetch('?/payLink', {
			method: 'POST',
			body: fd,
			headers: { 'x-sveltekit-action': 'true' }
		});
		const result = deserialize(await res.text());
		if (result.type === 'success' && typeof result.data?.payLink === 'string') {
			createdPayLink = result.data.payLink;
			await copy(result.data.payLink, m.shop_order_pay_link_copied());
		} else {
			toast.error(
				result.type === 'failure' && typeof result.data?.payLinkError === 'string'
					? result.data.payLinkError
					: m.admin_toast_error()
			);
		}
	}

	async function run(action: string, success: string) {
		if (busy) return;
		busy = true;
		try {
			await submitAction(action, {});
			toast.success(success);
		} catch {
			toast.error(m.admin_toast_error());
		} finally {
			busy = false;
		}
	}

	async function cancelOrder() {
		const ok = await confirmAction({
			title: m.shop_order_cancel_confirm_title({ number: order.orderNumber }),
			body: m.shop_order_cancel_confirm_body(),
			confirmLabel: m.shop_order_cancel(),
			cancelLabel: m.shop_order_keep(),
			tone: 'critical'
		});
		if (ok) await run('?/cancel', m.shop_order_cancelled_toast());
	}

	/**
	 * `use:enhance` for the dialogs and inline forms: close and toast on
	 * success; on failure keep the dialog open and show the server's
	 * message (the server stays the authority on every rule).
	 */
	function submitWith(success: string, onSuccess?: () => void): SubmitFunction {
		return () => {
			busy = true;
			return async ({ result, update }) => {
				busy = false;
				if (result.type === 'success') {
					onSuccess?.();
					await update();
					toast.success(success);
				} else if (result.type === 'failure') {
					const err = (result.data as { error?: unknown } | undefined)?.error;
					toast.error(typeof err === 'string' ? err : m.admin_toast_error());
					await update({ reset: false });
				} else {
					await update();
				}
			};
		};
	}

	const primaryAction = $derived.by<(MenuAction & { loading?: boolean }) | undefined>(() => {
		switch (primaryActionKind({ canFulfil, canDeliver, payLinkOffered: isPending && !!data.payLink })) {
			case 'fulfil':
				return { label: m.shop_order_fulfil_items(), icon: Truck, onSelect: () => (fulfilOpen = true) };
			case 'deliver':
				return {
					label: m.shop_order_mark_delivered(),
					loading: busy,
					onSelect: () => run('?/deliver', m.shop_order_delivered_toast())
				};
			case 'payLink':
				return {
					label: m.shop_order_copy_pay_link(),
					icon: Link2,
					onSelect: createAndCopyPayLink
				};
			default:
				return undefined;
		}
	});

	const secondaryActions = $derived<MenuAction[]>(
		canRefund
			? [{ label: m.shop_order_refund(), icon: RefreshCw, onSelect: () => (refundOpen = true) }]
			: []
	);
	const moreActions = $derived<MenuAction[]>(
		isPending
			? [{ label: m.shop_order_cancel(), icon: Ban, tone: 'critical', onSelect: cancelOrder }]
			: []
	);

	// ── Refund form ─────────────────────────────────────────────────
	let refundAmount = $state('');
	// Full by default: the common case, and the submit button never
	// opens on "Refund ฿0.00".
	let refundKind = $state<'refund_partial' | 'refund_full'>('refund_full');
	const refundSatang = $derived.by(() => {
		if (refundKind === 'refund_full') return data.refundableSatang;
		const n = Number(refundAmount);
		return refundAmount.trim() && !Number.isNaN(n) ? Math.round(n * 100) : 0;
	});
	const refundOverflow = $derived(refundSatang > data.refundableSatang);

	/**
	 * The dialog is the confirmation step: the button names the amount
	 * and the dialog says it cannot be undone, so there is no second
	 * confirm stacked on top of it.
	 */
	const refundEnhance: SubmitFunction = (input) => {
		if (refundOverflow || refundSatang <= 0) {
			input.cancel();
			return;
		}
		return submitWith(m.shop_order_refunded_toast(), () => {
			refundOpen = false;
			refundAmount = '';
		})(input);
	};

	// ── Labels ──────────────────────────────────────────────────────
	const EVENT_LABELS: Record<string, () => string> = {
		created: m.shop_order_event_created,
		paid: m.shop_order_event_paid,
		fulfilled: m.shop_order_event_fulfilled,
		delivered: m.shop_order_event_delivered,
		cancelled: m.shop_order_event_cancelled,
		refund: m.shop_order_event_refund,
		note: m.shop_order_event_note,
		return_requested: m.shop_order_event_return_requested,
		return_approved: m.shop_order_event_return_approved,
		return_received: m.shop_order_event_return_received,
		return_refunded: m.shop_order_event_return_refunded,
		return_rejected: m.shop_order_event_return_rejected
	};
	const eventLabel = (kind: string) => EVENT_LABELS[kind]?.() ?? kind;

	const ADJUSTMENT_LABELS: Record<string, () => string> = {
		refund_partial: m.shop_order_adj_refund_partial,
		refund_full: m.shop_order_adj_refund_full,
		discount: m.shop_order_adj_discount,
		credit: m.shop_order_adj_credit,
		fee: m.shop_order_adj_fee
	};
	const adjustmentLabel = (kind: string) => ADJUSTMENT_LABELS[kind]?.() ?? kind;

	const notes = $derived(data.events.filter((e) => e.kind === 'note').slice(0, 3));

	const itemsTitle = $derived(
		`${isCancelled ? statusLabel('order', 'cancelled') : statusLabel('fulfillment', order.fulfillmentStatus)} (${itemCount})`
	);

	const selectClass =
		'type-body h-11 w-full rounded-md border border-input bg-background px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-9';
	const rowClass = 'flex items-baseline justify-between gap-3';
	/**
	 * Contact links (email, phone, maps, the customer's orders) are the
	 * actions an owner taps on a phone, so below md each is a full-width
	 * 44px row with an icon instead of a 20px underlined line.
	 */
	const actionRow =
		'type-body -mx-2 flex min-h-11 min-w-0 items-center gap-2 rounded-md px-2 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-8';
</script>

<svelte:head>
	<title>{order.orderNumber} — {m.shop_admin_orders()} — {adminBrand()}</title>
</svelte:head>

{#snippet badges()}
	<StatusBadge domain="payment" status={order.financialStatus} />
	{#if isCancelled}
		<StatusBadge domain="order" status="cancelled" />
	{:else}
		<StatusBadge domain="fulfillment" status={order.fulfillmentStatus} />
	{/if}
	{#if order.returnStatus}
		<StatusBadge domain="return" status={order.returnStatus} />
	{/if}
{/snippet}



<Page
	width="default"
	title={order.orderNumber}
	titleMeta={badges}
	description={m.shop_order_placed_meta({
		date: formatDateTime(order.createdAt, locale),
		channel: channelLabel(order.channel)
	})}
	backHref={listHref}
	backLabel={m.shop_admin_orders()}
	pagination={{
		prevHref: data.neighbours.prev ? orderHref(data.neighbours.prev.id) : null,
		nextHref: data.neighbours.next ? orderHref(data.neighbours.next.id) : null,
		prevLabel: data.neighbours.prev
			? `${m.shop_order_prev()}: ${data.neighbours.prev.orderNumber}`
			: m.shop_order_prev(),
		nextLabel: data.neighbours.next
			? `${m.shop_order_next()}: ${data.neighbours.next.orderNumber}`
			: m.shop_order_next()
	}}
	{primaryAction}
	{secondaryActions}
	{moreActions}
	stickyPrimary
>
	<ResourceLayout>
		{#snippet main()}
			<!-- Phones: the numbers that matter before scrolling. -->
			<Card class="lg:hidden" title={m.shop_order_summary()}>
				<div class="{rowClass} type-heading">
					<span>{m.shop_order_total()}</span>
					<span class="tabular-nums">{money(order.totalSatang)}</span>
				</div>
				<div class="flex flex-wrap gap-1.5">{@render badges()}</div>
			</Card>

			<Card title={itemsTitle} flush>
				<ul class="divide-y divide-border border-t border-border">
					{#each order.items as item (item.id)}
						{@const linked = data.productByItemId[item.id]}
						<li class="type-body flex gap-3 px-4 py-3 sm:px-5">
							<Thumbnail src={linked?.mediaId ? `/api/media/${linked.mediaId}` : null} />
							<div class="min-w-0 flex-1">
								<!--
									The visible text is the SNAPSHOT (what was bought); the
									live title is only a tooltip, and only when it differs.
								-->
								{#if linked}
									<a
										href={resolve('/(admin)/admin/shop/products/[id]', { id: linked.productId })}
										title={linked.title && linked.title !== item.titleSnapshot
											? m.shop_order_live_title({ title: linked.title })
											: undefined}
										class="rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
									>
										{lineTitle(item.titleSnapshot)}
									</a>
								{:else}
									<span class="font-medium">{lineTitle(item.titleSnapshot)}</span>
								{/if}
								{#if item.skuSnapshot}
									<p class="type-help text-muted-foreground">{m.shop_order_sku({ sku: item.skuSnapshot })}</p>
								{/if}
								<p class="type-help text-muted-foreground tabular-nums">
									{m.shop_order_price_qty({
										price: money(item.priceSnapshotSatang),
										qty: String(item.quantity)
									})}
								</p>
							</div>
							<div class="text-right tabular-nums">{money(item.lineSubtotalSatang)}</div>
						</li>
					{/each}
				</ul>
				{#if fulfillment || canFulfil || canDeliver || isPending}
				<!-- On phones the Fulfil / Deliver button lives in the sticky bar. -->
				<div class="space-y-3 border-t border-border type-body px-[var(--admin-space-card)] py-3 {fulfillment || isPending ? '' : 'hidden sm:block'}">
					{#if fulfillment}
						<div class="flex flex-wrap items-center gap-x-2 gap-y-1">
							<Truck class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
							<span>
								{fulfillment.carrier
									? m.shop_order_shipped_with({ carrier: carrierLabel(fulfillment.carrier) })
									: m.shop_order_shipped()}
							</span>
							{#if fulfillment.trackingNumber}
								<span class="text-muted-foreground">·</span>
								<span class="text-muted-foreground">{m.shop_order_tracking()}</span>
								{#if fulfillmentTrackingUrl}
									<!-- External carrier tracking URL, not an app route. -->
									<LinkAction href={fulfillmentTrackingUrl} external class="gap-1 tabular-nums underline">
										{fulfillment.trackingNumber}<ExternalLink class="h-3 w-3" aria-hidden="true" />
									</LinkAction>
								{:else}
									<span class="tabular-nums">{fulfillment.trackingNumber}</span>
								{/if}
							{/if}
							{#if fulfillment.notifiedAt}
								<span class="type-help text-muted-foreground">· {m.shop_order_customer_notified()}</span>
							{/if}
						</div>
					{/if}
					{#if canFulfil || canDeliver}
						<div class="hidden justify-end sm:flex">
							{#if canFulfil}
								<Button variant="outline" onclick={() => (fulfilOpen = true)}>
									<Truck aria-hidden="true" />{m.shop_order_fulfil_items()}
								</Button>
							{:else}
								<Button
									variant="outline"
									disabled={busy}
									onclick={() => run('?/deliver', m.shop_order_delivered_toast())}
								>
									{m.shop_order_mark_delivered()}
								</Button>
							{/if}
						</div>
					{:else if isPending}
						<p class="text-muted-foreground">{m.shop_order_fulfil_after_payment()}</p>
					{/if}
				</div>
				{/if}
			</Card>

			<Card title={m.shop_order_payment()}>
				<div class="type-body space-y-1.5">
					<div class={rowClass}>
						<span class="text-muted-foreground">
							{m.shop_order_subtotal()}
							<span class="type-caption">· {m.shop_admin_items_count({ count: String(itemCount) })}</span>
						</span>
						<span class="tabular-nums">{money(order.subtotalSatang)}</span>
					</div>
					{#if order.discountSatang > 0}
						<div class={rowClass}>
							<span class="text-muted-foreground">
								{m.shop_order_discount()}
								{#if order.discountCodeSnapshot}<span class="type-caption">· {order.discountCodeSnapshot}</span>{/if}
							</span>
							<span class="tabular-nums">−{money(order.discountSatang)}</span>
						</div>
					{/if}
					<div class={rowClass}>
						<span class="text-muted-foreground">{m.shop_order_shipping()}</span>
						<span class="tabular-nums">{money(order.shippingSatang)}</span>
					</div>
					{#if order.taxSatang > 0}
						<div class={rowClass}>
							<span class="text-muted-foreground">{m.shop_order_tax()}</span>
							<span class="tabular-nums">{money(order.taxSatang)}</span>
						</div>
					{/if}
					{#if order.taxIncludedSatang > 0}
						<div class={rowClass}>
							<span class="text-muted-foreground">{m.shop_order_tax_included()}</span>
							<span class="tabular-nums text-muted-foreground">{money(order.taxIncludedSatang)}</span>
						</div>
					{/if}
					<div class="{rowClass} border-t border-border pt-2 font-semibold">
						<span>{m.shop_order_total()}</span>
						<span class="tabular-nums">{money(order.totalSatang)}</span>
					</div>
					<div class={rowClass}>
						<span class="text-muted-foreground">
							{m.shop_order_paid_by_customer()}
							{#if order.providerName && order.paidAt}<span class="type-caption">· {m.shop_order_via({ provider: providerName })}</span>{/if}
						</span>
						<span class="tabular-nums">{money(order.paidAt ? order.totalSatang : 0)}</span>
					</div>
					{#each order.adjustments as adj (adj.id)}
						<div class="{rowClass} type-help">
							<span class="text-muted-foreground">
								{adjustmentLabel(adj.kind)}{adj.reason ? ` — ${adj.reason}` : ''}
								<span class="type-caption">· {formatAdminDate(adj.createdAt, locale)}</span>
							</span>
							<span class="shrink-0 tabular-nums">{money(adj.amountSatang)}</span>
						</div>
					{/each}
					{#if data.refundedSatang > 0}
						{#if order.adjustments.length === 0}
							<div class={rowClass}>
								<span class="text-muted-foreground">{m.shop_order_refunded()}</span>
								<span class="tabular-nums">−{money(data.refundedSatang)}</span>
							</div>
						{/if}
						<div class="{rowClass} font-medium">
							<span>{m.shop_order_remaining_refundable()}</span>
							<span class="tabular-nums">{money(data.refundableSatang)}</span>
						</div>
					{/if}
				</div>
				{#if isPending && data.payLink}
					<div class="space-y-2 border-t border-border pt-3">
						<PayLinkForm
							locales={data.payLink.locales}
							link={payLink}
							error={form && 'payLinkError' in form ? (form.payLinkError as string) : null}
						/>
						{#if lineShareHref}
							<!-- External share URL, not an app route. -->
							<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
							<Button variant="outline" size="sm" href={lineShareHref} target="_blank" rel="noopener noreferrer">
								<MessageCircle aria-hidden="true" />{m.shop_order_share_line()}
							</Button>
						{/if}
						<p class="type-help text-muted-foreground">
							{payLinkHelpKind(order.providerName) === 'slip'
								? m.shop_order_pay_link_help_slip()
								: m.shop_order_pay_link_help()}
						</p>
					</div>
				{:else if canRefund}
					<div class="flex justify-end border-t border-border pt-3">
						<Button variant="outline" size="sm" onclick={() => (refundOpen = true)}>
							<RefreshCw aria-hidden="true" />{m.shop_order_refund()}
						</Button>
					</div>
				{:else if refundBlocked}
					<p class="type-help border-t border-border pt-3 text-muted-foreground">
						{m.shop_order_refund_unavailable({ provider: providerName })}
					</p>
				{/if}
			</Card>

			{#if data.cod?.unpaid || (form && 'codCancelled' in form && form.codCancelled)}
				<Card title={m.shop_cod_admin_title()}>
					{#if data.cod?.unpaid}
						<!-- PR 7: cash on delivery ships first; the cash is recorded when
						     the courier brings it back (Payments card, or the Admin API). -->
						<div class="type-body space-y-2" role="note">
							<p class="type-help text-muted-foreground">
								{m.shop_cod_admin_note({ amount: money(order.totalSatang) })}
								{#if data.cod.feeSatang > 0}
									{m.shop_cod_admin_fee({ fee: money(data.cod.feeSatang) })}
								{/if}
							</p>
							<details>
								<summary
									class="type-caption type-medium inline-flex min-h-11 cursor-pointer list-none items-center gap-2 rounded-md border border-input bg-background px-3 py-1.5 md:min-h-9 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 [&::-webkit-details-marker]:hidden"
								>
									{m.shop_cod_cancel_open()}
								</summary>
								<form method="POST" action="?/cancelCod" use:enhance class="mt-2 space-y-2">
									<Label for="codCancelReason" class="type-label ">{m.shop_cod_cancel_label()}</Label>
									<Input id="codCancelReason" name="reason" maxlength={300} required />
									<p class="type-help text-muted-foreground">{m.shop_cod_cancel_help()}</p>
									<Button type="submit" size="sm" variant="outline">{m.shop_cod_cancel_submit()}</Button>
								</form>
							</details>
							{#if form && 'codError' in form && form.codError}
								<p role="alert" class="type-caption text-[color:var(--admin-critical-text)]">{form.codError}</p>
							{/if}
						</div>
					{/if}
					{#if form && 'codCancelled' in form && form.codCancelled}
						<p role="status" class="type-body text-muted-foreground">{m.shop_cod_cancel_done()}</p>
					{/if}
				</Card>
			{/if}

			<PaymentsCard
				payments={data.payments}
				events={data.paymentEvents}
				unappliedSatang={data.unappliedSatang}
				slipsWaiting={data.slipsWaiting}
				error={form && 'paymentError' in form ? (form.paymentError as string) : null}
			>
				{#if form && 'paymentRecorded' in form && form.paymentRecorded}
					<p role="status" class="type-help text-muted-foreground">{m.shop_record_done()}</p>
				{/if}
				{#if order.financialStatus === 'pending' && order.status === 'pending'}
					<RecordPaymentForm
						orderNumber={order.orderNumber}
						totalSatang={order.totalSatang}
						nonce={data.recordPaymentNonce}
						defaultMethod={order.providerName === 'promptpay_direct'
							? 'promptpay'
							: data.cod
								? 'cod'
								: 'bank_transfer'}
						allowCod={!!data.cod}
						error={form && 'recordError' in form ? (form.recordError as string) : null}
					/>
				{/if}
			</PaymentsCard>

			{#if data.returns.length > 0}
				<Card title={m.shop_order_returns()}>
					<ul class="space-y-3">
						{#each data.returns as ret (ret.id)}
							<li class="type-body space-y-2 rounded-md border border-border p-3">
								<div class="flex items-center justify-between gap-2">
									<div class="flex items-center gap-2">
										<Undo2 class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
										<StatusBadge domain="return" status={ret.state} />
									</div>
									<span class="type-help text-muted-foreground">{formatDateTime(ret.createdAt, locale)}</span>
								</div>
								{#if ret.reasonText}
									<p class="text-muted-foreground">“{ret.reasonText}”</p>
								{/if}
								{#if ret.state === 'requested' || ret.state === 'approved'}
									<div class="flex flex-wrap gap-2">
										<form method="POST" action="?/returnTransition" use:enhance={submitWith(m.shop_order_return_updated())}>
											<input type="hidden" name="returnId" value={ret.id} />
											<input type="hidden" name="to" value={ret.state === 'requested' ? 'approved' : 'received'} />
											<Button type="submit" size="sm" disabled={busy}>
												{ret.state === 'requested' ? m.shop_order_return_approve() : m.shop_order_return_received()}
											</Button>
										</form>
										<form method="POST" action="?/returnTransition" use:enhance={submitWith(m.shop_order_return_updated())}>
											<input type="hidden" name="returnId" value={ret.id} />
											<input type="hidden" name="to" value="rejected" />
											<Button type="submit" size="sm" variant="outline" disabled={busy}>
												{m.shop_order_return_reject()}
											</Button>
										</form>
									</div>
								{:else if ret.state === 'received'}
									<p class="type-help text-muted-foreground">{m.shop_order_return_refund_hint()}</p>
								{/if}
							</li>
						{/each}
					</ul>
				</Card>
			{/if}

			<Card title={m.shop_order_timeline()} id="timeline">
				<form
					method="POST"
					action="?/addNote"
					use:enhance={submitWith(m.shop_order_note_added())}
					class="flex items-start gap-2"
				>
					<Label for="note-message" class="sr-only">{m.shop_order_comment_label()}</Label>
					<Input
						id="note-message"
						name="message"
						maxlength={500}
						required
						placeholder={m.shop_order_comment_placeholder()}
						class="flex-1"
					/>
					<Button type="submit" variant="outline" disabled={busy}>{m.shop_order_post()}</Button>
				</form>
				{#if data.events.length === 0}
					<p class="type-body text-muted-foreground">{m.shop_order_no_events()}</p>
				{:else}
					<ol class="relative space-y-4 border-l border-border pl-5">
						{#each data.events as event (event.id)}
							<li class="type-body relative">
								<span
									class="absolute -left-[1.6rem] top-1.5 h-2.5 w-2.5 rounded-full border-2 border-card {event.kind === 'note' ? 'bg-foreground' : 'bg-muted-foreground'}"
									aria-hidden="true"
								></span>
								<div class="flex flex-wrap items-baseline gap-x-2">
									<span class="font-medium">{eventLabel(event.kind)}</span>
									<span class="type-help text-muted-foreground">
										{formatAdminDate(event.createdAt, locale)}{event.actorEmail ? ` · ${event.actorEmail}` : ''}
									</span>
								</div>
								{#if event.message}
									<p class="mt-0.5 whitespace-pre-line text-muted-foreground">{orderEventText(event.message, locale)}</p>
								{/if}
							</li>
						{/each}
					</ol>
				{/if}
			</Card>
		{/snippet}

		{#snippet aside()}
			<Card title={m.shop_order_notes()}>
				{#snippet action()}
					<LinkAction href="#note-message">{m.shop_order_add_note()}</LinkAction>
				{/snippet}
				{#if notes.length === 0}
					<p class="type-body text-muted-foreground">{m.shop_order_notes_empty()}</p>
				{:else}
					<ul class="type-body space-y-2">
						{#each notes as note (note.id)}
							<li>
								<p class="whitespace-pre-line">{note.message}</p>
								<p class="type-help text-muted-foreground">{formatAdminDate(note.createdAt, locale)}</p>
							</li>
						{/each}
					</ul>
				{/if}
			</Card>

			<Card title={m.shop_order_customer()}>
				<div class="type-body space-y-1">
					{#if shipping?.name}<p class="pb-1 font-medium">{shipping.name}</p>{/if}
					<a
						href="{resolve('/(admin)/admin/shop/orders')}?q={encodeURIComponent(order.email)}"
						class={actionRow}
					>
						<ReceiptText class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="underline underline-offset-2">{m.shop_order_customer_orders({ count: String(data.customerOrderCount) })}</span>
					</a>
					<div class="flex items-center justify-between gap-2">
						<!-- mailto: is not an app route. -->
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
						<a href="mailto:{order.email}" class="{actionRow} flex-1">
							<Mail class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span class="min-w-0 truncate underline underline-offset-2">{order.email}</span>
						</a>
						<button
							type="button"
							onclick={() => copy(order.email, m.admin_copied())}
							aria-label={m.shop_order_copy_email()}
							title={m.shop_order_copy_email()}
							class="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8 md:w-8"
						>
							<Copy class="h-4 w-4" aria-hidden="true" />
						</button>
					</div>
					{#if shipping?.phone}
						<!-- tel: is not an app route. -->
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
						<a href="tel:{shipping.phone}" class={actionRow}>
							<Phone class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
							<span class="underline underline-offset-2 tabular-nums">{shipping.phone}</span>
						</a>
					{/if}
				</div>
			</Card>

			<Card title={m.shop_order_shipping_address()}>
				{#snippet action()}
					{#if shipping}
						<button
							type="button"
							onclick={() => copy(addressLines(shipping).join('\n'), m.admin_copied())}
							aria-label={m.shop_order_copy_address()}
							title={m.shop_order_copy_address()}
							class="inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:h-8 md:w-8"
						>
							<Copy class="h-4 w-4" aria-hidden="true" />
						</button>
					{/if}
				{/snippet}
				{#if shipping}
					<address class="type-body not-italic">
						{#each addressLines(shipping) as line, i (i)}<span class="block">{line}</span>{/each}
					</address>
					<!-- External maps URL, not an app route. -->
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -->
					<a
						href="https://www.google.com/maps/search/?api=1&query={encodeURIComponent(addressLines(shipping).slice(1).join(', '))}"
						target="_blank"
						rel="noopener noreferrer"
						class="{actionRow} mt-1"
					>
						<MapPin class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
						<span class="underline underline-offset-2">{m.shop_order_open_maps()}</span>
					</a>
				{:else}
					<p class="type-body text-muted-foreground">{m.shop_order_no_shipping()}</p>
				{/if}
			</Card>

			<Card title={m.shop_order_billing_address()}>
				{#if billingSame || !billing}
					<p class="type-body text-muted-foreground">{m.shop_order_billing_same()}</p>
				{:else}
					<address class="type-body not-italic">
						{#each addressLines(billing) as line, i (i)}<span class="block">{line}</span>{/each}
					</address>
				{/if}
				{#if billing?.taxId}
					<p class="type-body">
						{m.shop_order_tax_id({ id: billing.taxId })}{billing.branchCode ? ` · ${m.shop_order_branch({ code: billing.branchCode })}` : ''}
					</p>
				{/if}
			</Card>

			<Card title={m.shop_order_channel()}>
				<p class="type-body">{channelLabel(order.channel)}</p>
				{#if order.discountCodeSnapshot}
					<p class="type-body text-muted-foreground">{m.shop_order_discount_code({ code: order.discountCodeSnapshot })}</p>
				{/if}
			</Card>

			<Card title={m.shop_order_risk()}>
				<p class="type-body text-muted-foreground">{m.shop_order_risk_none()}</p>
			</Card>
		{/snippet}
	</ResourceLayout>
</Page>

<Dialog.Root bind:open={fulfilOpen}>
	<Dialog.Content size="fullscreen">
		<form
			method="POST"
			action="?/fulfil"
			use:enhance={submitWith(m.shop_order_fulfilled_toast(), () => (fulfilOpen = false))}
			class="flex min-h-0 flex-1 flex-col"
		>
			<Dialog.Header>
				<Dialog.Title>{m.shop_order_fulfil_title({ number: order.orderNumber })}</Dialog.Title>
				<Dialog.Description>{m.shop_order_fulfil_help()}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Body class="space-y-4">
				<ul class="divide-y divide-border rounded-md border border-border">
					{#each order.items as item (item.id)}
						{@const linked = data.productByItemId[item.id]}
						<li class="type-body flex items-center gap-3 p-3">
							<Thumbnail src={linked?.mediaId ? `/api/media/${linked.mediaId}` : null} />
							<span class="min-w-0 flex-1 truncate">{lineTitle(item.titleSnapshot)}</span>
							<span class="tabular-nums text-muted-foreground">× {item.quantity}</span>
						</li>
					{/each}
				</ul>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="carrier">{m.shop_order_carrier()}</Label>
						<select id="carrier" name="carrier" class={selectClass}>
							<option value="">{m.shop_order_carrier_none()}</option>
							{#each CARRIERS as carrier (carrier.id)}
								<option value={carrier.id}>{carrier.label}</option>
							{/each}
						</select>
					</div>
					<div class="space-y-1.5">
						<Label for="trackingNumber">
							{m.shop_order_tracking_number()}
							<span class="font-normal text-muted-foreground">({m.shop_order_optional()})</span>
						</Label>
						<Input id="trackingNumber" name="trackingNumber" maxlength={64} autocomplete="off" class="tabular-nums" />
					</div>
				</div>
			</Dialog.Body>
			<Dialog.Footer>
				<Dialog.Close class="type-body type-medium inline-flex h-11 items-center justify-center rounded-md border border-input px-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9">
					{m.admin_cancel()}
				</Dialog.Close>
				<Button type="submit" disabled={busy}>
					<Truck aria-hidden="true" />{m.shop_order_fulfil_items()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>

<Dialog.Root bind:open={refundOpen}>
	<Dialog.Content size="md">
		<form method="POST" action="?/refund" use:enhance={refundEnhance} class="flex min-h-0 flex-1 flex-col">
			<Dialog.Header>
				<Dialog.Title>{m.shop_order_refund_title({ number: order.orderNumber })}</Dialog.Title>
				<Dialog.Description>{m.shop_order_refund_up_to({ amount: money(data.refundableSatang) })}</Dialog.Description>
			</Dialog.Header>
			<Dialog.Body class="space-y-4">
				<!-- #110: dedupe key minted per render: a double submit replays one refund. -->
				<input type="hidden" name="idempotencyKey" value={data.refundIdempotencyKey} />
				{#if data.offlineRefund}
					<p class="type-help text-muted-foreground">{m.shop_refund_offline_note()}</p>
				{/if}
				<fieldset class="space-y-2">
					<legend class="type-body type-medium mb-1">{m.shop_order_refund_kind()}</legend>
					<label class="type-body flex min-h-11 items-center gap-3 md:min-h-9">
						<input type="radio" name="kind" value="refund_full" bind:group={refundKind} class="h-5 w-5 accent-primary md:h-4 md:w-4" />
						{m.shop_order_refund_full()}
					</label>
					<label class="type-body flex min-h-11 items-center gap-3 md:min-h-9">
						<input type="radio" name="kind" value="refund_partial" bind:group={refundKind} class="h-5 w-5 accent-primary md:h-4 md:w-4" />
						{m.shop_order_refund_partial()}
					</label>
				</fieldset>
				{#if refundKind === 'refund_partial'}
					<div class="space-y-1.5">
						<Label for="amount">{m.shop_order_refund_amount()}</Label>
						<Input
							id="amount"
							name="amount"
							inputmode="decimal"
							pattern={'[0-9]+(\\.[0-9]{1,2})?'}
							bind:value={refundAmount}
							aria-describedby="amount-help"
							aria-invalid={refundOverflow ? 'true' : undefined}
							class="tabular-nums"
						/>
						<p id="amount-help" class="type-help {refundOverflow ? 'text-destructive' : 'text-muted-foreground'}">
							{refundOverflow
								? m.shop_order_refund_exceeds({ amount: money(data.refundableSatang) })
								: m.shop_order_refund_up_to({ amount: money(data.refundableSatang) })}
						</p>
					</div>
				{/if}
				<div class="space-y-1.5">
					<Label for="reason">{m.shop_order_refund_reason()}</Label>
					<Input id="reason" name="reason" maxlength={200} placeholder={m.shop_order_refund_reason_placeholder()} />
				</div>
				<!-- An offline refund sends no money (note above); only an
				     online provider refunds automatically. -->
				{#if !data.offlineRefund}
					<p class="type-help rounded-md bg-muted px-3 py-2">
						{m.shop_order_refund_confirm_body({ provider: providerName })}
					</p>
				{/if}
			</Dialog.Body>
			<Dialog.Footer>
				<Dialog.Close class="type-body type-medium inline-flex h-11 items-center justify-center rounded-md border border-input px-4 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9">
					{m.admin_cancel()}
				</Dialog.Close>
				<Button type="submit" variant="destructive" disabled={busy || refundOverflow || refundSatang <= 0}>
					<RefreshCw aria-hidden="true" />{m.shop_order_refund_submit({ amount: money(refundSatang) })}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
