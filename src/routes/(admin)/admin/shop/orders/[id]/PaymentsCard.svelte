<script lang="ts">
	import { resolve } from '$app/paths';
	import { Card } from '$lib/components/admin';
	/**
	 * Payment ledger for one order (0058/0059): every attempt, the money
	 * that arrived, and money that arrived but was NOT applied (refund
	 * due). Self-contained so the order page only mounts it.
	 */
	import type { Snippet } from 'svelte';
	import { enhance } from '$app/forms';
	import { AlertTriangle } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import { StatusBadge } from '$lib/components/admin';
	import type { StatusTone } from '$lib/components/admin';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatDateTime, formatMoney } from '$lib/i18n/format';
	import { providerLabel } from '$lib/shop/provider-label';
	import { parseUnappliedNote } from '$plugins/shop/unapplied-reason';

	type PaymentRow = {
		id: string;
		kind: string;
		provider: string;
		method: string | null;
		providerRef: string | null;
		providerChargeId: string | null;
		reference: string | null;
		status: string;
		amountSatang: number;
		note: string | null;
		createdAt: string;
		processedAt: string | null;
		resolvedAt: string | null;
		resolutionNote: string | null;
	};
	type EventRow = {
		id: string;
		provider: string;
		source: string;
		eventType: string | null;
		outcome: string;
		amountSatang: number | null;
		detail: string | null;
		createdAt: string;
	};

	let {
		payments,
		events,
		unappliedSatang,
		error = null,
		slipsWaiting = 0,
		children,
	}: {
		payments: PaymentRow[];
		events: EventRow[];
		unappliedSatang: number;
		error?: string | null;
		/** Transfer slips of this order waiting for staff (0060). */
		slipsWaiting?: number;
		/** Actions for the order's payment (PR 4: "Record payment"). */
		children?: Snippet;
	} = $props();

	const STATUS_LABEL: Record<string, () => string> = {
		pending: m.shop_pay_status_pending,
		succeeded: m.shop_pay_status_succeeded,
		failed: m.shop_pay_status_failed,
		cancelled: m.shop_pay_status_cancelled,
		unapplied: m.shop_pay_status_unapplied,
	};
	const STATUS_TONE: Record<string, StatusTone> = {
		pending: 'attention',
		succeeded: 'success',
		failed: 'neutral',
		cancelled: 'neutral',
		unapplied: 'critical',
	};
	const METHOD_LABEL: Record<string, () => string> = {
		promptpay: m.shop_pay_method_promptpay,
		card: m.shop_pay_method_card,
		truemoney: m.shop_pay_method_truemoney,
		linepay: m.shop_pay_method_linepay,
		shopeepay: m.shop_pay_method_shopeepay,
		mobile_banking: m.shop_pay_method_mobile_banking,
		bank_transfer: m.shop_pay_method_bank_transfer,
		cash: m.shop_pay_method_cash,
		cod: m.shop_pay_method_cash,
		other: m.shop_pay_method_other,
	};

	const methodLabel = (method: string | null) =>
		method ? (METHOD_LABEL[method]?.() ?? method) : m.shop_pay_method_unknown();
	const statusLabel = (row: PaymentRow) =>
		row.status === 'unapplied' && row.resolvedAt
			? m.shop_pay_status_resolved()
			: (STATUS_LABEL[row.status]?.() ?? row.status);
	const statusTone = (row: PaymentRow): StatusTone =>
		row.status === 'unapplied' && row.resolvedAt
			? 'neutral'
			: (STATUS_TONE[row.status] ?? 'neutral');
	// Same formatter as the order header (admin locale, Gregorian year,
	// Bangkok time), so one page never shows two calendars, and the
	// server and the browser render the same text.
	const when = (iso: string | null) => (iso ? formatDateTime(iso, getLocale()) : '');
	const FINANCIAL_LABEL: Record<string, () => string> = {
		pending: m.shop_status_pending,
		paid: m.shop_status_paid,
		refunded: m.shop_status_refunded,
		cancelled: m.shop_status_cancelled,
	};
	const satang = (v: string | undefined) =>
		v && /^\d+$/.test(v) ? formatMoney(Number(v), getLocale()) : '?';
	/**
	 * Unapplied notes are stored as codes (unapplied-reason.ts) and worded
	 * here, in the admin's language. Older rows hold English text: shown as is.
	 */
	function unappliedText(note: string): string {
		const parsed = parseUnappliedNote(note);
		if (!parsed) return note;
		const status = parsed.params.status ?? '';
		const statusLabel = FINANCIAL_LABEL[status]?.() ?? status;
		switch (parsed.code) {
			case 'amount_mismatch':
				return m.shop_ux_amount_mismatch({
					reported: satang(parsed.params.reported),
					total: satang(parsed.params.total),
				});
			case 'not_payable':
				return m.shop_ux_not_payable({ status: statusLabel });
			case 'second_payment':
				return m.shop_ux_second_payment();
			case 'slip_not_payable':
				return m.shop_ux_slip_not_payable({ status: statusLabel });
		}
	}
	// Newest first: the row staff act on is usually the latest.
	const rows = $derived([...payments].reverse());
</script>

<Card title={m.shop_pay_title()} id="payments">
	<div class="type-body space-y-3">

	{#if unappliedSatang > 0}
		<div
			role="alert"
			class="type-body flex gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-3"
		>
			<AlertTriangle class="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--admin-critical-text)]" aria-hidden="true" />
			<div class="space-y-1">
				<p class="font-medium text-[color:var(--admin-critical-text)]">
					{m.shop_pay_refund_due_title({ amount: formatSatang(unappliedSatang as Satang, 'th') })}
				</p>
				<p class="type-help text-muted-foreground">{m.shop_pay_refund_due_body()}</p>
			</div>
		</div>
	{/if}

	{#if error}
		<p role="alert" class="type-caption text-[color:var(--admin-critical-text)]">{error}</p>
	{/if}

	{#if slipsWaiting > 0}
		<p class="type-caption rounded-md border border-border bg-muted/40 px-3 py-2">
			{m.shop_slips_order_waiting({ count: slipsWaiting })}
			<a
				href={resolve('/(admin)/admin/shop/payments/slips')}
				class="ml-1 rounded-sm font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>{m.shop_slips_review_link()}</a
			>
		</p>
	{/if}

	{#if rows.length === 0}
		<p class="type-help text-muted-foreground">{m.shop_pay_empty()}</p>
	{:else}
		<ul class="divide-y divide-border">
			{#each rows as row (row.id)}
				<li class="space-y-2 py-2 first:pt-0 last:pb-0">
					<div class="flex flex-wrap items-start justify-between gap-2">
						<div class="min-w-0 space-y-0.5">
							<div class="flex flex-wrap items-center gap-2">
								<span class="font-medium">{providerLabel(row.provider)}</span>
								<span class="type-help text-muted-foreground">· {methodLabel(row.method)}</span>
								<StatusBadge status={row.status} label={statusLabel(row)} tone={statusTone(row)} />
							</div>
							<div class="type-help text-muted-foreground">
								{when(row.processedAt ?? row.createdAt)}
								{#if row.kind === 'charge' && (row.providerChargeId ?? row.providerRef)}
									·
									<span class="break-all font-mono"
										>{row.providerChargeId ?? row.providerRef}</span
									>
								{/if}
							</div>
							{#if row.kind !== 'charge' && row.reference}
								<div class="type-help text-muted-foreground">
									{m.shop_pay_ref({ ref: row.reference })}
								</div>
							{/if}
							{#if row.note && row.status === 'unapplied'}
								<div class="type-caption text-[color:var(--admin-critical-text)]">{unappliedText(row.note)}</div>
							{:else if row.note && row.kind === 'manual'}
								<div class="type-help text-muted-foreground">{row.note}</div>
							{/if}
							{#if row.resolvedAt && row.resolutionNote}
								<div class="type-help text-muted-foreground">
									{m.shop_pay_resolved_by({ note: row.resolutionNote })}
								</div>
							{/if}
						</div>
						<span
							class="tabular-nums {row.status === 'succeeded'
								? 'font-medium'
								: row.status === 'unapplied' && !row.resolvedAt
									? 'font-medium text-[color:var(--admin-critical-text)]'
									: 'text-muted-foreground'}"
						>
							{formatSatang(row.amountSatang as Satang, 'th')}
						</span>
					</div>
					{#if row.status === 'unapplied' && !row.resolvedAt}
						<form
							method="POST"
							action="?/resolveUnapplied"
							use:enhance
							class="flex flex-col gap-2 rounded-md border border-input bg-muted/30 p-2 sm:flex-row sm:items-end"
						>
							<input type="hidden" name="txId" value={row.id} />
							<div class="flex-1 space-y-1">
								<Label for="resolve-{row.id}" class="type-label ">
									{m.shop_pay_resolve_note_label()}
								</Label>
								<Input
									id="resolve-{row.id}"
									name="note"
									required
									maxlength={500}
									placeholder={m.shop_pay_resolve_note_placeholder()}
								/>
							</div>
							<Button type="submit" size="sm" variant="outline">
								{m.shop_pay_resolve_submit()}
							</Button>
						</form>
					{/if}
				</li>
			{/each}
		</ul>
	{/if}

	{@render children?.()}

	<details class="type-caption">
		<summary
			class="cursor-pointer rounded-sm py-3.5 text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:py-0"
		>
			{m.shop_pay_events_title({ count: String(events.length) })}
		</summary>
		{#if events.length === 0}
			<p class="mt-2 text-muted-foreground">{m.shop_pay_events_empty()}</p>
		{:else}
			<ul class="mt-2 space-y-1">
				{#each events as ev (ev.id)}
					<li class="flex flex-wrap gap-x-2 text-muted-foreground">
						<span class="tabular-nums">{when(ev.createdAt)}</span>
						<span class="text-foreground">{ev.provider}/{ev.source}</span>
						{#if ev.eventType}<span class="font-mono">{ev.eventType}</span>{/if}
						<span class="font-medium text-foreground">{ev.outcome}</span>
						{#if ev.amountSatang != null}
							<span class="tabular-nums">{formatSatang(ev.amountSatang as Satang, 'th')}</span>
						{/if}
						{#if ev.detail}<span class="break-all">{ev.detail}</span>{/if}
					</li>
				{/each}
			</ul>
		{/if}
	</details>
	</div>
</Card>
