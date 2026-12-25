<script lang="ts">
	/**
	 * Product sync status for one product (contracts/connectors/product-sync.md):
	 * who owns which field, when it last synced, lifecycle notes, the
	 * per-product title/description flag and "Update from Tonbab".
	 * `#tonbab-lock-note` is what the locked inputs point at.
	 */
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Banner, Card } from '$lib/components/admin';
	import { Button } from '$lib/components/ui/button';
	import { formatDateTime } from '$lib/i18n/format';

	type Source = {
		externalId: string;
		syncedAt: string | null;
		sourceStatus: string;
		hiddenBySourceAt: string | null;
		sourceDeletedAt: string | null;
		warnings: string[];
	};
	let {
		sync
	}: {
		sync: {
			enabled: boolean;
			sources: Source[];
			lockedFields: string[];
			titleSync: boolean;
			titleSyncOverride: boolean | null;
			lastSyncedAt: string | null;
			editUrl: string | null;
		};
	} = $props();

	const locale = getLocale();
	let busy = $state(false);

	const FIELD_LABEL: Record<string, () => string> = {
		sku: m.psync_field_sku,
		barcode: m.psync_field_barcode,
		variants: m.psync_field_variants,
		weight: m.psync_field_weight,
		cost: m.psync_field_cost,
		vendor: m.psync_field_vendor,
		stock: m.psync_field_stock,
		price: m.psync_field_price,
		title: m.psync_field_title,
		description: m.psync_field_description
	};
	const owned = $derived(sync.lockedFields.map((f) => FIELD_LABEL[f]?.() ?? f).join(', '));
	const warnings = $derived(new Set(sync.sources.flatMap((s) => s.warnings)));
	const hidden = $derived(sync.sources.some((s) => s.hiddenBySourceAt));
	const deleted = $derived(sync.sources.some((s) => s.sourceDeletedAt));
	const single = $derived(sync.sources.length === 1);
	const titleValue = $derived(
		sync.titleSyncOverride === null ? 'inherit' : sync.titleSyncOverride ? 'on' : 'off'
	);
	const submit = () => {
		busy = true;
		return async ({ update }: { update: () => Promise<void> }) => {
			await update();
			busy = false;
		};
	};
</script>

<Card title={m.psync_card_title()}>
	<div class="space-y-3">
		<p class="flex flex-wrap items-center gap-2 text-sm">
			<span
				class="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium"
				>{m.psync_badge()}</span
			>
			<span class="text-muted-foreground">
				{sync.lastSyncedAt
					? m.psync_last_synced({ when: formatDateTime(sync.lastSyncedAt, locale) })
					: m.psync_never_synced()}
			</span>
			{#if sync.editUrl}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external Tonbab URL -->
				<a href={sync.editUrl} target="_blank" rel="noopener noreferrer" class="text-sm font-medium text-primary underline-offset-4 hover:underline">{m.psync_edit_in_tonbab()}</a>
			{/if}
		</p>

		{#if !sync.enabled}
			<Banner tone="attention">{m.psync_sync_off()}</Banner>
		{/if}
		{#if hidden}
			<Banner tone="attention">{m.psync_hidden()}</Banner>
		{:else if warnings.has('available_again')}
			<Banner tone="info">{m.psync_available_again()}</Banner>
		{/if}
		{#if deleted}
			<Banner tone="attention">{m.psync_deleted_in_tonbab()}</Banner>
		{/if}
		{#if warnings.has('needs_english_title')}
			<Banner tone="attention">{m.psync_needs_english_title()}</Banner>
		{/if}
		{#if warnings.has('variant_missing_in_tonbab')}
			<Banner tone="info">{m.psync_variant_missing()}</Banner>
		{/if}
		{#if warnings.has('price_vat_mode_mismatch')}
			<Banner tone="attention">{m.psync_vat_mismatch()}</Banner>
		{/if}
		{#if warnings.has('options_mismatch')}
			<Banner tone="info">{m.psync_options_mismatch()}</Banner>
		{/if}

		<dl class="grid gap-2 text-sm sm:grid-cols-[max-content_1fr] sm:gap-x-4">
			<dt class="font-medium">{m.psync_owned_by_tonbab()}</dt>
			<dd class="text-muted-foreground">{owned}</dd>
			<dt class="font-medium">{m.psync_owned_by_site()}</dt>
			<dd class="text-muted-foreground">{m.psync_site_fields()}</dd>
		</dl>
		<p id="tonbab-lock-note" class="text-[13px] leading-[18px] text-muted-foreground">
			{m.psync_lock_note()}
		</p>

		<div class="flex flex-col gap-4 border-t border-border pt-3 lg:flex-row lg:items-end lg:justify-between">
			{#if single}
				<form method="POST" action="?/setTitleSync" use:enhance={submit} class="flex flex-wrap items-end gap-2">
					<label class="block">
						<span class="text-sm font-medium">{m.psync_title_sync()}</span>
						<select
							name="title_sync"
							value={titleValue}
							class="mt-1 block h-11 rounded-[var(--admin-radius-control)] border border-input bg-background px-3 text-sm sm:h-9"
						>
							<option value="inherit"
								>{m.psync_title_sync_inherit({
									value: (sync.titleSyncOverride === null ? sync.titleSync : false)
										? m.psync_on()
										: m.psync_off()
								})}</option
							>
							<option value="on">{m.psync_on()}</option>
							<option value="off">{m.psync_off()}</option>
						</select>
					</label>
					<Button type="submit" variant="outline" disabled={busy}>{m.psync_save()}</Button>
				</form>
			{:else}
				<p class="text-[13px] leading-[18px] text-muted-foreground">{m.psync_title_sync_multi()}</p>
			{/if}

			{#if sync.enabled}
				<form method="POST" action="?/syncFromTonbab" use:enhance={submit} class="space-y-2">
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="copy_content" class="h-5 w-5 rounded border-input accent-primary sm:h-4 sm:w-4" />
						{m.psync_update_content()}
					</label>
					<label class="flex items-center gap-2 text-sm">
						<input type="checkbox" name="copy_images" class="h-5 w-5 rounded border-input accent-primary sm:h-4 sm:w-4" />
						{m.psync_update_images()}
					</label>
					<Button type="submit" disabled={busy}>{m.psync_update()}</Button>
				</form>
			{/if}
		</div>
	</div>
</Card>
