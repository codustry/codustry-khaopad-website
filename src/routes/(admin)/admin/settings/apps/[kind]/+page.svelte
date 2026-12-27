<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		Card,
		Banner,
		StatusBadge,
		EmptyState,
		confirmAction,
		enhanceWithToast
	} from '$lib/components/admin';
	import { CircleCheck } from '@lucide/svelte';
	import { CONNECTOR_STATUS, JOB_STATUS, CAPABILITY_LABEL, fmtTime, statusOf } from '../labels';

	type Problem = { id: string; kind: string; status: string; lastError: string | null; updatedAt: string };
	let {
		data,
		form
	}: {
		form: { pairing?: { code: string; expiresAt: string }; error?: string } | null;
		data: {
			manifest: {
				kind: string;
				name: string;
				description: string;
				capabilities: string[];
				canSyncNow: boolean;
				setupHref: string | null;
			};
			install: {
				id: string;
				status: string;
				capabilities: string[];
				lastRunAt: string | null;
				lastInboundAt: string | null;
				lastOutboundAt: string | null;
				lastError: string | null;
				lastErrorAt: string | null;
				createdAt: string;
			} | null;
			health: { errors24h: number; lastActivityAt: string | null; queued: number };
			problems: Problem[];
			canDisconnect: boolean;
			canPair: boolean;
			canGrantDiscounts: boolean;
			discountAccess: { granted: boolean } | null;
			productSync: {
				priceOwner: 'tonbab' | 'khaopad';
				syncTitleDescription: boolean;
				hideWhenArchivedInTonbab: boolean;
				autoCreateDrafts: boolean;
			} | null;
		};
	} = $props();

	const locale = getLocale();
	const status = $derived(statusOf(CONNECTOR_STATUS, data.install?.status ?? 'not_connected'));
	const activityHref = $derived(
		resolve('/(admin)/admin/settings/apps/[kind]/activity', { kind: data.manifest.kind })
	);

	let copied = $state(false);
	async function copyCode(code: string) {
		await navigator.clipboard.writeText(code);
		copied = true;
	}

	async function confirmDisconnect(e: SubmitEvent) {
		const form = e.currentTarget as HTMLFormElement;
		if (form.dataset.confirmed === '1') {
			delete form.dataset.confirmed;
			return;
		}
		e.preventDefault();
		e.stopImmediatePropagation();
		const ok = await confirmAction({
			title: m.admin_apps_disconnect_confirm({ name: data.manifest.name }),
			body: m.admin_apps_disconnect_body(),
			confirmLabel: m.admin_apps_disconnect(),
			tone: 'critical'
		});
		if (ok) {
			form.dataset.confirmed = '1';
			form.requestSubmit();
		}
	}
</script>

<svelte:head>
	<title>{data.manifest.name} — {m.admin_apps_title()} — {adminBrand()}</title>
</svelte:head>

{#snippet statusMeta()}
	<StatusBadge status={data.install?.status ?? 'not_connected'} label={status.label()} tone={status.tone} />
{/snippet}

<Page
	width="narrow"
	title={data.manifest.name}
	description={data.manifest.description}
	backHref={resolve('/(admin)/admin/settings/apps')}
	backLabel={m.admin_apps_back()}
	titleMeta={statusMeta}
	primaryAction={data.install?.status === 'active' && data.manifest.canSyncNow
		? { label: m.admin_apps_sync_now(), form: 'sync-now-form' }
		: undefined}
	secondaryActions={[{ label: m.admin_apps_view_activity(), href: activityHref }]}
>
	{#snippet banner()}
		{#if data.install?.status === 'paused'}
			<Banner tone="attention">{m.admin_apps_paused_note()}</Banner>
		{:else if data.install?.lastError && data.health.errors24h > 0}
			<Banner tone="critical" title={m.admin_apps_last_error()}>{data.install.lastError}</Banner>
		{/if}
	{/snippet}

	<form
		id="sync-now-form"
		method="POST"
		action="?/syncNow"
		class="hidden"
		use:enhance={enhanceWithToast({ success: m.admin_apps_sync_queued() })}
	></form>

	<div class="space-y-[var(--admin-space-section)]">
		{#if form?.pairing}
			<Card title={m.admin_apps_pair_code_title()}>
				<div class="space-y-3">
					<Banner tone="attention">
						{m.admin_apps_pair_code_once({ time: fmtTime(form.pairing.expiresAt, locale) })}
					</Banner>
					<label class="sr-only" for="pairing-code">{m.admin_apps_pair_code_title()}</label>
					<textarea
						id="pairing-code"
						readonly
						rows="4"
						class="w-full break-all rounded-md border border-input bg-muted p-2 font-mono text-xs"
						onfocus={(e) => (e.currentTarget as HTMLTextAreaElement).select()}>{form.pairing.code}</textarea
					>
					<Button type="button" onclick={() => copyCode(form!.pairing!.code)}>
						{copied ? m.admin_apps_copied() : m.admin_apps_copy()}
					</Button>
				</div>
			</Card>
		{/if}

		{#if !data.install || data.install.status === 'pending'}
			<Card>
				<EmptyState
					size="sm"
					title={data.install ? m.admin_apps_pending_help() : m.admin_apps_not_connected_help()}
					description={data.canPair ? m.admin_apps_pair_help() : undefined}
				>
					{#snippet action()}
						{#if data.canPair}
							<form method="POST" action="?/pair" use:enhance={enhanceWithToast()}>
								<Button type="submit">
									{data.install ? m.admin_apps_regenerate() : m.admin_apps_connect()}
								</Button>
							</form>
						{:else if data.manifest.setupHref}
							<Button href={data.manifest.setupHref}>{m.admin_apps_setup()}</Button>
						{/if}
					{/snippet}
				</EmptyState>
				{#if data.install && data.canPair}
					<p class="mt-2 text-center text-xs text-muted-foreground">{m.admin_apps_regenerate_note()}</p>
				{/if}
			</Card>
			<Card title={m.admin_apps_capabilities()}>
				<ul class="space-y-1 text-sm">
					{#each data.manifest.capabilities as cap (cap)}
						<li>{CAPABILITY_LABEL[cap]?.() ?? cap}</li>
					{/each}
				</ul>
			</Card>
		{:else}
			<Card title={m.admin_apps_status_heading()}>
				<dl class="grid grid-cols-1 gap-x-6 gap-y-3 text-sm sm:grid-cols-2">
					<div>
						<dt class="text-muted-foreground">{m.admin_apps_connected_since()}</dt>
						<dd>{fmtTime(data.install.createdAt, locale)}</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">{m.admin_apps_last_sync()}</dt>
						<dd>
							{data.install.lastRunAt || data.health.lastActivityAt
								? fmtTime(data.install.lastRunAt ?? data.health.lastActivityAt, locale)
								: m.admin_apps_never()}
						</dd>
					</div>
					<div>
						<dt class="text-muted-foreground">{m.admin_apps_problems()}</dt>
						<dd class={data.health.errors24h > 0 ? 'font-medium text-destructive' : ''}>
							{data.health.errors24h > 0
								? m.admin_apps_errors_24h({ count: data.health.errors24h })
								: m.admin_apps_no_errors()}
						</dd>
					</div>
					{#if data.health.queued > 0}
						<div>
							<dt class="sr-only">{m.admin_apps_jobs_title()}</dt>
							<dd>{m.admin_apps_queued({ count: data.health.queued })}</dd>
						</div>
					{/if}
				</dl>
				{#if data.manifest.setupHref}
					<p class="mt-4 text-sm">
						<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- manifest setupHref is a fixed admin path from code -->
						<a class="underline underline-offset-2" href={data.manifest.setupHref}>{m.admin_apps_setup()}</a>
					</p>
				{/if}
			</Card>

			<Card title={m.admin_apps_capabilities()} description={m.admin_apps_capabilities_help()}>
				<form
					method="POST"
					action="?/capabilities"
					use:enhance={enhanceWithToast({ success: m.admin_apps_saved() })}
					class="space-y-3"
				>
					<fieldset class="space-y-2">
						<legend class="sr-only">{m.admin_apps_capabilities()}</legend>
						{#each data.manifest.capabilities as cap (cap)}
							<label class="flex items-center gap-2 text-sm">
								<input
									type="checkbox"
									name="capability"
									value={cap}
									checked={data.install.capabilities.includes(cap)}
									class="size-4 rounded border-border"
								/>
								{CAPABILITY_LABEL[cap]?.() ?? cap}
							</label>
						{/each}
					</fieldset>
					<Button type="submit" variant="outline" size="sm">{m.admin_apps_save()}</Button>
				</form>
			</Card>

			{#if data.productSync}
				{@const ps = data.productSync}
				<Card title={m.psync_settings_title()} description={m.psync_settings_help()}>
					{#if !data.install.capabilities.includes('products.sync')}
						<p class="text-sm text-muted-foreground">{m.psync_sync_off()}</p>
					{/if}
					<form
						method="POST"
						action="?/productSync"
						use:enhance={enhanceWithToast({ success: m.psync_settings_saved() })}
						class="space-y-3"
					>
						<fieldset class="space-y-2">
							<legend class="text-sm font-medium">{m.psync_setting_price_owner()}</legend>
							<label class="flex items-center gap-2 text-sm">
								<input type="radio" name="price_owner" value="tonbab" checked={ps.priceOwner === 'tonbab'} class="size-4" />
								{m.psync_price_owner_tonbab()}
							</label>
							<label class="flex items-center gap-2 text-sm">
								<input type="radio" name="price_owner" value="khaopad" checked={ps.priceOwner === 'khaopad'} class="size-4" />
								{m.psync_price_owner_khaopad()}
							</label>
						</fieldset>
						<label class="flex items-center gap-2 text-sm">
							<input type="checkbox" name="sync_title_description" checked={ps.syncTitleDescription} class="size-4 rounded border-border" />
							{m.psync_setting_title()}
						</label>
						<label class="flex items-center gap-2 text-sm">
							<input type="checkbox" name="hide_when_archived" checked={ps.hideWhenArchivedInTonbab} class="size-4 rounded border-border" />
							{m.psync_setting_hide()}
						</label>
						<label class="flex items-center gap-2 text-sm">
							<input type="checkbox" name="auto_create_drafts" checked={ps.autoCreateDrafts} class="size-4 rounded border-border" />
							{m.psync_setting_auto()}
						</label>
						<Button type="submit" variant="outline" size="sm">{m.admin_apps_save()}</Button>
					</form>
				</Card>
			{/if}

			{#if data.discountAccess}
				<Card title={m.admin_apps_discounts_title()} description={m.admin_apps_discounts_help()}>
					{#if data.discountAccess.granted}
						<p class="flex items-center gap-2 text-sm text-muted-foreground">
							<CircleCheck class="size-4" aria-hidden="true" />{m.admin_apps_discounts_granted()}
						</p>
					{:else if data.canGrantDiscounts}
						<form method="POST" action="?/grantDiscounts" use:enhance={enhanceWithToast({ success: m.admin_apps_discounts_granted() })}>
							<Button type="submit" variant="outline" size="sm">{m.admin_apps_discounts_grant()}</Button>
						</form>
					{:else}
						<p class="text-sm text-muted-foreground">{m.admin_apps_discounts_ask()}</p>
					{/if}
				</Card>
			{/if}

			<Card title={m.admin_apps_problems()}>
				{#snippet action()}
					<a class="text-sm underline underline-offset-2" href={activityHref}>{m.admin_apps_view_activity()}</a>
				{/snippet}
				{#if data.problems.length === 0}
					<p class="flex items-center gap-2 text-sm text-muted-foreground">
						<CircleCheck class="size-4" aria-hidden="true" />{m.admin_apps_no_problems()}
					</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.problems as p (p.id)}
							{@const js = statusOf(JOB_STATUS, p.status)}
							<li class="flex flex-col gap-1 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
								<div class="min-w-0">
									<span class="font-mono text-xs">{p.kind}</span>
									<p class="truncate text-muted-foreground">{p.lastError}</p>
								</div>
								<StatusBadge status={p.status} label={js.label()} tone={js.tone} />
							</li>
						{/each}
					</ul>
				{/if}
			</Card>

			<Card>
				<div class="flex flex-wrap gap-2">
					{#if data.install.status === 'paused'}
						<form method="POST" action="?/resume" use:enhance={enhanceWithToast()}>
							<Button type="submit" variant="outline">{m.admin_apps_resume()}</Button>
						</form>
					{:else}
						<form method="POST" action="?/pause" use:enhance={enhanceWithToast()}>
							<Button type="submit" variant="outline">{m.admin_apps_pause()}</Button>
						</form>
					{/if}
					{#if data.canDisconnect}
						<form
							method="POST"
							action="?/disconnect"
							onsubmit={confirmDisconnect}
							use:enhance={enhanceWithToast({ success: m.admin_apps_disconnected_toast() })}
						>
							<Button type="submit" variant="outline" class="text-destructive">
								{m.admin_apps_disconnect()}
							</Button>
						</form>
					{/if}
				</div>
			</Card>
		{/if}
	</div>
</Page>
