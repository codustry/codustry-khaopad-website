<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Badge, Button, Input } from '$lib/components/ui';
	import { Banner, Card, Field, Page } from '$lib/components/admin';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	const rows = [
		{
			key: 'ga4',
			label: m.admin_pixels_ga4(),
			help: m.admin_pixels_ga4_help(),
			placeholder: 'G-XXXXXXXXXX',
			secret: 'GA4_API_SECRET',
		},
		{
			key: 'meta',
			label: m.admin_pixels_meta(),
			help: m.admin_pixels_meta_help(),
			placeholder: '123456789012345',
			secret: 'META_CAPI_TOKEN',
		},
		{
			key: 'tiktok',
			label: m.admin_pixels_tiktok(),
			help: m.admin_pixels_tiktok_help(),
			placeholder: 'CXXXXXXXXXXXXXXXXXXX',
			secret: 'TIKTOK_EVENTS_TOKEN',
		},
		{
			key: 'line',
			label: m.admin_pixels_line(),
			help: m.admin_pixels_line_help(),
			placeholder: '00000000-0000-0000-0000-000000000000',
			secret: null,
		},
	] as const;

	const statusLabel: Record<string, () => string> = {
		pending: m.admin_pixels_status_pending,
		sent: m.admin_pixels_status_sent,
		skipped: m.admin_pixels_status_skipped,
		failed: m.admin_pixels_status_failed,
	};
</script>

<svelte:head>
	<title>{m.admin_pixels_title()} — {adminBrand()}</title>
</svelte:head>

<Page width="narrow" title={m.admin_pixels_title()} description={m.admin_pixels_help()} backHref={resolve('/(admin)/admin/settings')} backLabel={m.cms_settings()}>
	<div class="space-y-[var(--admin-space-section)]">
		<Card title={m.admin_pixels_ids()}>
			<form method="POST" use:enhance={() => async ({ update }) => update({ reset: false })} class="space-y-4">
				{#if form?.saved}
					<Banner tone="success">{m.admin_pixels_saved()}</Banner>
				{/if}
				{#each rows as row (row.key)}
					<Field
						label={row.label}
						help={row.help}
						error={form?.invalid === row.key ? m.admin_pixels_invalid() : null}
					>
						{#snippet control(a)}
							<Input
								id={a.id}
								aria-describedby={a.describedBy}
								aria-invalid={a.invalid}
								name={row.key}
								value={data.ids[row.key]}
								placeholder={row.placeholder}
								autocomplete="off"
								spellcheck={false}
							/>
						{/snippet}
					</Field>
					{#if row.secret}
						<p class="-mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
							<span>{m.admin_pixels_server_side()}</span>
							<code class="font-mono">{row.secret}</code>
							{#if data.secrets[row.key]}
								<Badge variant="default">{m.admin_pixels_secret_set()}</Badge>
							{:else}
								<Badge variant="outline">{m.admin_pixels_secret_missing()}</Badge>
							{/if}
						</p>
					{:else}
						<p class="-mt-2 text-xs text-muted-foreground">{m.admin_pixels_line_browser_only()}</p>
					{/if}
				{/each}
				<p class="text-xs text-muted-foreground">{m.admin_pixels_consent_note()}</p>
				<Button type="submit">{m.admin_pixels_save()}</Button>
			</form>
		</Card>

		<Card title={m.admin_pixels_recent()} description={m.admin_pixels_recent_help()}>
			{#if data.recent.length === 0}
				<p class="text-sm text-muted-foreground">{m.admin_pixels_recent_empty()}</p>
			{:else}
				<ul class="divide-y divide-border">
					{#each data.recent as r (r.id)}
						<li class="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
							<span class="font-mono text-xs">{r.eventId}</span>
							<span class="flex flex-wrap items-center gap-2 text-xs">
								{#each Object.entries(r.results) as [dest, res] (dest)}
									<span class={res.ok ? 'text-foreground' : 'text-destructive'}
										>{dest}{res.status ? ` ${res.status}` : ''}</span
									>
								{/each}
								<Badge variant={r.status === 'sent' ? 'default' : r.status === 'failed' ? 'outline' : 'secondary'}
									>{statusLabel[r.status]?.() ?? r.status}</Badge
								>
							</span>
						</li>
					{/each}
				</ul>
			{/if}
		</Card>
	</div>
</Page>
