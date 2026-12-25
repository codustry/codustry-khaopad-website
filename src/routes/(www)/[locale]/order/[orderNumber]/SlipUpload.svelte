<script lang="ts">
	/**
	 * Transfer-slip upload for a direct-PromptPay order (PR 6). Mobile
	 * first: one big "choose slip" target, a preview, one send button.
	 * The server decides everything (access, limits, the check); this
	 * component only reads the slip's QR and shrinks the photo, both best
	 * effort. Without JavaScript the plain multipart form still works
	 * (no QR text: the slip waits for staff).
	 */
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import { ImageUp, CheckCircle2, Clock, AlertCircle } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { countdownText, readSlipQr, shrinkSlip } from '$lib/shop/slip-client';

	type SlipState = 'checking' | 'already_used' | 'not_accepted' | 'approved';
	let {
		canUpload,
		latest,
		payBy,
		accessEmail,
		sent = null,
		error = null,
	}: {
		canUpload: boolean;
		latest: { state: SlipState; message: string | null; sentAt: string } | null;
		payBy: string | null;
		accessEmail: string | null;
		/** The state the last upload in this visit returned. */
		sent?: SlipState | null;
		error?: string | null;
	} = $props();

	const MAX_BYTES = 5 * 1024 * 1024;
	let fileInput = $state<HTMLInputElement | null>(null);
	let preview = $state<string | null>(null);
	let reading = $state(false);
	let qrFound = $state<boolean | null>(null);
	let sending = $state(false);
	let localError = $state<string | null>(null);
	let prepared: Promise<{ blob: Blob; qr: string }> | null = null;

	// Live countdown to the end of the stock hold.
	let now = $state(Date.now());
	onMount(() => {
		const t = setInterval(() => (now = Date.now()), 1000);
		return () => clearInterval(t);
	});
	const remaining = $derived(payBy ? countdownText(Date.parse(payBy), now) : null);

	const slipState = $derived<SlipState | null>(sent ?? latest?.state ?? null);
	const ERRORS: Record<string, () => string> = {
		rate_limited: m.shop_slip_err_rate_limited,
		too_large: m.shop_slip_err_too_large,
		invalid_image: m.shop_slip_err_invalid_image,
		missing_file: m.shop_slip_err_missing_file,
		not_payable: m.shop_slip_err_not_payable,
		disabled: m.shop_slip_err_not_payable,
		storage_unavailable: m.shop_slip_err_generic,
		not_found: m.shop_slip_err_generic,
		error: m.shop_slip_err_generic,
	};
	const errorText = $derived(
		localError ?? (error ? (ERRORS[error] ?? m.shop_slip_err_generic)() : null),
	);

	function onPick(e: Event) {
		const file = (e.currentTarget as HTMLInputElement).files?.[0];
		localError = null;
		qrFound = null;
		if (preview) URL.revokeObjectURL(preview);
		preview = null;
		prepared = null;
		if (!file) return;
		if (!file.type.startsWith('image/')) {
			localError = m.shop_slip_err_invalid_image();
			return;
		}
		preview = URL.createObjectURL(file);
		reading = true;
		// Read the QR from the ORIGINAL photo (sharpest), then shrink.
		prepared = (async () => {
			const qr = await readSlipQr(file);
			const blob = await shrinkSlip(file);
			qrFound = qr.length > 0;
			reading = false;
			return { blob, qr };
		})();
	}
</script>

<section class="space-y-3 rounded-md border border-border bg-background p-4" aria-labelledby="slip-heading">
	<h3 id="slip-heading" class="flex items-center gap-2 text-base font-semibold">
		<ImageUp class="h-5 w-5" aria-hidden="true" />
		{m.shop_slip_upload_title()}
	</h3>

	{#if payBy}
		<p class="flex items-center gap-2 text-sm" aria-live="off">
			<Clock class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
			{#if remaining}
				<span>
					{m.shop_slip_pay_within()}
					<span class="font-semibold tabular-nums">{remaining}</span>
				</span>
			{:else}
				<span class="text-muted-foreground">{m.shop_slip_time_passed()}</span>
			{/if}
		</p>
	{/if}

	{#if slipState}
		<div
			role="status"
			class="flex gap-2 rounded-md border p-3 text-sm {slipState === 'checking'
				? 'border-border bg-muted/40'
				: slipState === 'approved'
					? 'border-border bg-muted/40'
					: 'border-destructive/40 bg-background'}"
		>
			{#if slipState === 'checking'}
				<Clock class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
				<div>
					<p class="font-medium">{m.shop_slip_state_checking()}</p>
					<p class="text-xs text-muted-foreground">{m.shop_slip_state_checking_note()}</p>
				</div>
			{:else if slipState === 'approved'}
				<CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
				<p class="font-medium">{m.shop_slip_state_approved()}</p>
			{:else if slipState === 'already_used'}
				<AlertCircle class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
				<div>
					<p class="font-medium">{m.shop_slip_state_used()}</p>
					<p class="text-xs">{m.shop_slip_state_used_note()}</p>
				</div>
			{:else}
				<AlertCircle class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
				<div>
					<p class="font-medium">{m.shop_slip_state_rejected()}</p>
					{#if latest?.message && !sent}
						<p class="text-xs">{m.shop_slip_shop_says({ message: latest.message })}</p>
					{/if}
					<p class="text-xs">{m.shop_slip_send_another()}</p>
				</div>
			{/if}
		</div>
	{/if}

	{#if canUpload && slipState !== 'approved'}
		<p class="text-sm text-muted-foreground">
			{slipState === 'checking' ? m.shop_slip_help_again() : m.shop_slip_help()}
		</p>
		<form
			method="POST"
			action="?/uploadSlip"
			enctype="multipart/form-data"
			use:enhance={async ({ formData, cancel }) => {
				localError = null;
				const file = formData.get('slip');
				if (!(file instanceof File) || file.size === 0) {
					localError = m.shop_slip_err_missing_file();
					cancel();
					return;
				}
				sending = true;
				if (prepared) {
					const { blob, qr } = await prepared;
					if (blob.size > MAX_BYTES) {
						localError = m.shop_slip_err_too_large();
						sending = false;
						cancel();
						return;
					}
					formData.set('slip', blob, 'slip.jpg');
					formData.set('qr', qr);
				}
				return async ({ update }) => {
					await update();
					sending = false;
					if (preview) URL.revokeObjectURL(preview);
					preview = null;
					prepared = null;
					qrFound = null;
				};
			}}
			class="space-y-3"
		>
			{#if accessEmail}<input type="hidden" name="email" value={accessEmail} />{/if}
			<input type="hidden" name="qr" value="" />
			<label
				class="flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border-2 border-dashed border-input px-4 py-5 text-center text-sm focus-within:ring-2 focus-within:ring-ring hover:bg-muted/40"
			>
				{#if preview}
					<img src={preview} alt={m.shop_slip_preview_alt()} class="max-h-48 rounded border border-border object-contain" />
					<span class="text-xs text-muted-foreground">{m.shop_slip_change()}</span>
				{:else}
					<ImageUp class="h-6 w-6 text-muted-foreground" aria-hidden="true" />
					<span class="font-medium">{m.shop_slip_choose()}</span>
					<span class="text-xs text-muted-foreground">{m.shop_slip_limits()}</span>
				{/if}
				<input
					bind:this={fileInput}
					type="file"
					name="slip"
					accept="image/jpeg,image/png,image/webp,image/*"
					required
					class="sr-only"
					onchange={onPick}
				/>
			</label>
			{#if reading}
				<p class="text-xs text-muted-foreground" role="status">{m.shop_slip_reading()}</p>
			{:else if qrFound === true}
				<p class="flex items-center gap-1 text-xs" role="status">
					<CheckCircle2 class="h-3.5 w-3.5" aria-hidden="true" />{m.shop_slip_qr_found()}
				</p>
			{:else if qrFound === false}
				<p class="text-xs text-muted-foreground" role="status">{m.shop_slip_qr_missing()}</p>
			{/if}
			{#if errorText}
				<p role="alert" class="text-sm font-medium text-destructive">{errorText}</p>
			{/if}
			<Button type="submit" class="w-full sm:w-auto" disabled={sending || reading}>
				{sending ? m.shop_slip_sending() : m.shop_slip_send()}
			</Button>
		</form>
	{/if}
</section>
