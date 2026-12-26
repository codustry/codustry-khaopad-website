<script lang="ts">
	import { resolve } from '$app/paths';
	/**
	 * Transfer-slip review queue (0060). The server decides everything
	 * (admin+, approvable states, note rules, one payment per check);
	 * this page shows the facts and collects the decision.
	 */
	import { enhance } from '$app/forms';
	import { CheckCircle2, ImageOff, Trash2, XCircle } from '@lucide/svelte';
	import { Button, Input, Label } from '$lib/components/ui';
	import { Page, StatusBadge, EmptyState } from '$lib/components/admin';
	import type { StatusTone } from '$lib/components/admin';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import { slipRefLabel, type SlipChecks } from '$plugins/shop/slip-check';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type Row = PageData['open'][number];

	const STATUS: Record<string, { label: () => string; tone: StatusTone }> = {
		needs_review: { label: m.shop_slips_status_needs_review, tone: 'attention' },
		mismatch: { label: m.shop_slips_status_mismatch, tone: 'warning' },
		duplicate: { label: m.shop_slips_status_duplicate, tone: 'critical' },
		approved: { label: m.shop_slips_status_approved, tone: 'success' },
		rejected: { label: m.shop_slips_status_rejected, tone: 'neutral' },
	};
	const PROVIDER_NAMES: Record<string, string> = {
		easyslip: 'EasySlip',
		thunder: 'Thunder',
		slipok: 'SlipOK',
	};

	type Line = { ok: boolean | null; text: string };
	function checkLines(c: SlipChecks): Line[] {
		const lines: Line[] = [];
		lines.push(
			c.qr === 'read'
				? { ok: true, text: m.shop_slips_check_qr_read() }
				: { ok: null, text: m.shop_slips_check_qr_unreadable() },
		);
		lines.push(
			c.duplicate === 'clear'
				? { ok: true, text: m.shop_slips_check_dup_clear() }
				: c.duplicate === 'used'
					? { ok: false, text: m.shop_slips_check_dup_used() }
					: c.duplicate === 'provider'
						? { ok: false, text: m.shop_slips_check_dup_provider() }
						: { ok: null, text: m.shop_slips_check_dup_unknown() },
		);
		if (c.found === false) lines.push({ ok: false, text: m.shop_slips_check_not_found() });
		lines.push(
			c.amount === 'ok'
				? { ok: true, text: m.shop_slips_check_amount_ok() }
				: c.amount === 'short'
					? { ok: false, text: m.shop_slips_check_amount_short() }
					: c.amount === 'over'
						? { ok: false, text: m.shop_slips_check_amount_over() }
						: { ok: null, text: m.shop_slips_check_amount_unknown() },
		);
		lines.push(
			c.receiver === 'ok'
				? { ok: true, text: m.shop_slips_check_receiver_ok() }
				: c.receiver === 'mismatch'
					? { ok: false, text: m.shop_slips_check_receiver_mismatch() }
					: { ok: null, text: m.shop_slips_check_receiver_unknown() },
		);
		lines.push(
			c.date === 'ok'
				? { ok: true, text: m.shop_slips_check_date_ok() }
				: c.date === 'before_order'
					? { ok: false, text: m.shop_slips_check_date_before_order() }
					: c.date === 'old'
						? { ok: false, text: m.shop_slips_check_date_old() }
						: c.date === 'future'
							? { ok: false, text: m.shop_slips_check_date_future() }
							: { ok: null, text: m.shop_slips_check_date_unknown() },
		);
		return lines;
	}

	function providerText(row: Row): string {
		if (row.providerStatus === 'not_configured' || !row.provider) return m.shop_slips_provider_none();
		const name = PROVIDER_NAMES[row.provider] ?? row.provider;
		if (row.providerStatus === 'unavailable') {
			return m.shop_slips_provider_down({ name, detail: row.providerNote ?? '' });
		}
		if (row.providerStatus === 'skipped') return m.shop_slips_provider_skipped({ name });
		if (row.providerNote === 'possible_reuse') return m.shop_slips_possible_reuse();
		if (row.providerNote === 'ref_mismatch') return m.shop_slips_provider_ref_mismatch({ name });
		return m.shop_slips_provider_checked({ name });
	}

	const when = (iso: string | null) =>
		iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : '—';
	const money = (v: number | null) => (v === null ? '—' : formatSatang(v as Satang, 'th'));
	const errorFor = (id: string) =>
		form && 'error' in form && form.checkId === id ? (form.error as string) : null;
	let busy = $state<string | null>(null);
	const submit = (id: string) => () => {
		busy = id;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			busy = null;
		};
	};
</script>

<svelte:head>
	<title>{m.shop_slips_title()} — {adminBrand()}</title>
</svelte:head>

<Page width="wide" title={m.shop_slips_title()} description={m.shop_slips_intro()}>

	{#if form && 'done' in form && form.done}
		<p role="status" class="rounded-md border border-border bg-muted/40 px-3 py-2 text-sm">
			{form.done === 'approved'
				? m.shop_slips_approved_flash()
				: form.done === 'rejected'
					? m.shop_slips_rejected_flash()
					: m.shop_slips_deleted_flash()}
		</p>
	{/if}

	<section aria-labelledby="open-heading" class="space-y-3">
		<h2 id="open-heading" class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
			{m.shop_slips_open_heading()} ({data.open.length})
		</h2>
		{#if data.open.length === 0}
			<EmptyState title={m.shop_slips_empty()} />
		{:else}
			<ul class="space-y-4">
				{#each data.open as row (row.id)}
					{@render card(row, true)}
				{/each}
			</ul>
		{/if}
	</section>

	{#if data.decided.length > 0}
		<section aria-labelledby="decided-heading" class="space-y-3">
			<h2
				id="decided-heading"
				class="text-sm font-semibold uppercase tracking-wider text-muted-foreground"
			>
				{m.shop_slips_decided_heading()}
			</h2>
			<ul class="space-y-4">
				{#each data.decided as row (row.id)}
					{@render card(row, false)}
				{/each}
			</ul>
		</section>
	{/if}
</Page>

{#snippet card(row: Row, open: boolean)}
	<li class="rounded-lg border border-border p-4 text-sm" aria-labelledby={`slip-${row.id}`}>
		<div class="flex flex-wrap items-start justify-between gap-2">
			<div class="space-y-0.5">
				<h3 id={`slip-${row.id}`} class="font-medium">
					<a
						href={resolve('/(admin)/admin/shop/orders/[id]', { id: row.orderId })}
						class="rounded-sm underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						{m.shop_slips_order({ number: row.orderNumber })}
					</a>
				</h3>
				<p class="text-xs text-muted-foreground">{when(row.createdAt)}</p>
			</div>
			<StatusBadge
				status={row.status}
				label={STATUS[row.status]?.label() ?? row.status}
				tone={STATUS[row.status]?.tone ?? 'neutral'}
			/>
		</div>

		<div class="mt-3 grid gap-4 md:grid-cols-[12rem_1fr]">
			<div>
				{#if row.hasImage}
					<a
						href={resolve('/(admin)/admin/shop/payments/slips/[id]/image', { id: row.id })}
						target="_blank"
						rel="noopener noreferrer"
						class="block rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					>
						<img
							src={resolve('/(admin)/admin/shop/payments/slips/[id]/image', { id: row.id })}
							alt={m.shop_slips_image_alt({ number: row.orderNumber })}
							loading="lazy"
							width="192"
							height="256"
							class="h-64 w-48 rounded-md border border-border bg-muted object-contain"
						/>
						<span class="sr-only">{m.shop_slips_view_image()}</span>
					</a>
				{:else}
					<div
						class="flex h-32 w-48 flex-col items-center justify-center gap-1 rounded-md border border-dashed border-border text-xs text-muted-foreground"
					>
						<ImageOff class="h-4 w-4" aria-hidden="true" />
						{m.shop_slips_image_deleted()}
					</div>
				{/if}
			</div>

			<div class="space-y-3">
				<dl class="grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-3">
					<div>
						<dt class="text-muted-foreground">{m.shop_slips_expected()}</dt>
						<dd class="font-medium tabular-nums">{money(row.orderTotalSatang)}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">{m.shop_slips_slip_amount()}</dt>
						<dd class="font-medium tabular-nums">{money(row.slipAmountSatang)}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">{m.shop_slips_slip_time()}</dt>
						<dd>{when(row.slipAt)}</dd>
					</div>
					<div class="col-span-2 sm:col-span-2">
						<dt class="text-muted-foreground">{m.shop_slips_ref()}</dt>
						<dd class="break-all font-mono">{slipRefLabel(row.transRef) ?? '—'}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">{m.shop_slips_receiver()}</dt>
						<dd class="font-mono">{row.receiverProxy ?? '—'}</dd>
					</div>
				</dl>
				<p class="text-xs text-muted-foreground">{providerText(row)}</p>
				<ul class="space-y-1 text-xs" aria-label={m.shop_slips_checks_label()}>
					{#each checkLines(row.checks) as line (line.text)}
						<li class="flex items-start gap-1.5">
							{#if line.ok === true}
								<CheckCircle2 class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--admin-success-text)]" aria-hidden="true" />
							{:else if line.ok === false}
								<XCircle class="mt-0.5 h-3.5 w-3.5 shrink-0 text-[color:var(--admin-critical-text)]" aria-hidden="true" />
							{:else}
								<span class="mt-0.5 h-3.5 w-3.5 shrink-0 text-center text-muted-foreground" aria-hidden="true">?</span>
							{/if}
							<span class={line.ok === false ? 'text-[color:var(--admin-critical-text)]' : ''}>{line.text}</span>
						</li>
					{/each}
				</ul>

				{#if !open}
					<div class="space-y-1 text-xs text-muted-foreground">
						<p>
							{row.status === 'approved'
								? row.approvedVia === 'provider'
									? m.shop_slips_via_provider()
									: m.shop_slips_via_staff()
								: m.shop_slips_status_rejected()}
							· {when(row.decidedAt)}
						</p>
						{#if row.decisionNote}<p>{m.shop_slips_note()}: {row.decisionNote}</p>{/if}
						{#if row.customerNote}
							<p>{m.shop_slips_customer_was_told({ note: row.customerNote })}</p>
						{/if}
					</div>
				{/if}
			</div>
		</div>

		{#if errorFor(row.id)}
			<p role="alert" class="mt-3 text-sm text-[color:var(--admin-critical-text)]">{errorFor(row.id)}</p>
		{/if}

		{#if open}
			{#if !row.orderPayable && row.status !== 'duplicate'}
				<p class="mt-3 rounded-md border border-border bg-muted/40 p-2 text-xs">
					{m.shop_slips_order_not_pending({ status: row.orderFinancialStatus })}
				</p>
			{/if}
			<div class="mt-3 grid gap-3 lg:grid-cols-2">
				{#if row.status !== 'duplicate'}
					<form
						method="POST"
						action="?/approve"
						use:enhance={submit(row.id)}
						class="space-y-2 rounded-md border border-input bg-muted/30 p-3"
					>
						<input type="hidden" name="checkId" value={row.id} />
						<div class="space-y-1">
							<Label for={`note-${row.id}`} class="text-xs">
								{m.shop_slips_note()}{row.status === 'mismatch' || !row.orderPayable ? ' *' : ''}
							</Label>
							<Input
								id={`note-${row.id}`}
								name="note"
								maxlength={500}
								required={row.status === 'mismatch' || !row.orderPayable}
							/>
						</div>
						<Button type="submit" size="sm" disabled={busy === row.id}>
							<CheckCircle2 class="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
							{row.orderPayable
								? m.shop_slips_approve({ amount: money(row.orderTotalSatang) })
								: m.shop_slips_approve_unapplied()}
						</Button>
					</form>
				{/if}
				<form
					method="POST"
					action="?/reject"
					use:enhance={submit(row.id)}
					class="space-y-2 rounded-md border border-input p-3"
				>
					<input type="hidden" name="checkId" value={row.id} />
					<div class="space-y-1">
						<Label for={`cnote-${row.id}`} class="text-xs">{m.shop_slips_customer_note()} *</Label>
						<Input
							id={`cnote-${row.id}`}
							name="customerNote"
							maxlength={500}
							required
							placeholder={m.shop_slips_customer_note_placeholder()}
						/>
					</div>
					<Button type="submit" size="sm" variant="outline" disabled={busy === row.id}>
						<XCircle class="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
						{m.shop_slips_reject()}
					</Button>
				</form>
			</div>
		{/if}

		{#if row.hasImage}
			<form method="POST" action="?/deleteImage" use:enhance={submit(row.id)} class="mt-3">
				<input type="hidden" name="checkId" value={row.id} />
				<Button type="submit" size="sm" variant="ghost" disabled={busy === row.id}>
					<Trash2 class="mr-1.5 h-3.5 w-3.5" aria-hidden="true" />
					{m.shop_slips_delete_image()}
				</Button>
			</form>
		{/if}
	</li>
{/snippet}
