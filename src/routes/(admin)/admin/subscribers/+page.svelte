<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatAdminDate } from '$lib/i18n/format';
	import { Button } from '$lib/components/ui';
	import {
		confirmSubmit,
		IndexTable,
		StatusBadge,
		EmptyState,
		type Column
	} from '$lib/components/admin';
	import { Page, Card, Stack, Inline, Banner, LinkAction } from '$lib/components/admin/kit';
	import type { SubscriberRecord } from '$lib/server/content/types';

	let {
		data,
	}: {
		data: {
			subscribers: SubscriberRecord[];
			totalActive: number;
			providerConfigured: boolean;
		};
	} = $props();

	let sending = $state(false);
	let sendResult = $state<string | null>(null);

	function statusOf(s: SubscriberRecord): string {
		if (s.unsubscribedAt) return 'unsubscribed';
		if (!s.confirmedAt) return 'pending';
		return 'active';
	}

	type DigestResponse = {
		ok: boolean;
		dryRun?: boolean;
		subscribers?: number;
		articleCounts?: Record<string, number>;
		sent?: number;
		failed?: number;
		message?: string;
	};

	async function sendDigest(dryRun: boolean) {
		sending = true;
		sendResult = null;
		try {
			const res = await fetch(
				`/api/newsletter/send-digest?days=7${dryRun ? '&dryRun=1' : ''}`,
				{ method: 'POST' },
			);
			const body = (await res.json().catch(() => null)) as DigestResponse | null;
			if (!res.ok) {
				sendResult = m.cms_subscribers_send_failed({ message: String(body?.message ?? res.status) });
			} else if (dryRun) {
				sendResult = m.cms_subscribers_dry_run_result({
					count: String(body?.subscribers ?? 0),
					counts: JSON.stringify(body?.articleCounts ?? {}),
				});
			} else {
				sendResult = m.cms_subscribers_send_result({
					sent: String(body?.sent ?? 0),
					failed: String(body?.failed ?? 0),
				});
				await invalidateAll();
			}
		} catch (err) {
			sendResult = m.cms_subscribers_send_error({
				message: err instanceof Error ? err.message : String(err),
			});
		} finally {
			sending = false;
		}
	}

	const columns: Column<SubscriberRecord>[] = [
		{ key: 'email', header: m.cms_subscribers_email(), cell: emailCell },
		{ key: 'status', header: m.col_status(), cell: statusCell },
		{ key: 'locale', header: m.cms_subscribers_locale(), cell: localeCell, mobile: 'hidden' },
		{ key: 'signedUp', header: m.cms_subscribers_signed_up(), cell: signedUpCell },
		{ key: 'actions', header: m.col_actions(), align: 'right', cell: actionsCell, mobile: 'end' }
	];
</script>

{#snippet emailCell(s: SubscriberRecord)}
	<span class="block break-all">{s.email}</span>
{/snippet}

{#snippet statusCell(s: SubscriberRecord)}
	<StatusBadge domain="subscriber" status={statusOf(s)} />
{/snippet}

{#snippet localeCell(s: SubscriberRecord)}
	<span class="type-help ink-subdued">{s.locale === 'th' ? m.admin_article_content_th() : m.admin_article_content_en()}</span>
{/snippet}

{#snippet signedUpCell(s: SubscriberRecord)}
	<span class="type-help ink-subdued tabular-nums">{formatAdminDate(s.createdAt, getLocale())}</span>
{/snippet}

{#snippet actionsCell(s: SubscriberRecord)}
	<form
		method="POST"
		action="?/delete"
		use:enhance={confirmSubmit({
			title: m.admin_delete_named_confirm({ name: s.email }),
			body: m.admin_delete_cannot_undo(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		})}
		class="inline"
	>
		<input type="hidden" name="id" value={s.id} />
		<Button
			type="submit"
			variant="ghost"
			size="sm"
			class="text-destructive hover:text-destructive"
			aria-label={m.admin_delete_named_confirm({ name: s.email })}
		>
			{m.cms_delete()}
		</Button>
	</form>
{/snippet}

<svelte:head>
	<title>{m.cms_subscribers()} — {adminBrand()}</title>
</svelte:head>

<Page width="wide" title={m.cms_subscribers()} description={m.cms_subscribers_help()}>
	{#snippet titleMeta()}
		<StatusBadge
			status="active"
			label={m.admin_subscribers_active_count({ count: String(data.totalActive) })}
			tone="neutral"
		/>
	{/snippet}
	<Stack gap="section">
		{#if !data.providerConfigured}
			<Banner tone="attention" title={m.cms_subscribers_no_provider_title()}>
				<p>{m.cms_subscribers_no_provider_help()}</p>
				{#snippet action()}
					<LinkAction href={resolve('/(admin)/admin/settings')}>{m.admin_go_to_settings()}</LinkAction>
				{/snippet}
			</Banner>
		{:else}
			<Card title={m.cms_subscribers_send_digest()} description={m.cms_subscribers_send_digest_help()}>
				<Inline>
					<Button type="button" variant="outline" disabled={sending} onclick={() => sendDigest(true)}>
						{m.cms_subscribers_dry_run()}
					</Button>
					<Button type="button" disabled={sending} onclick={() => sendDigest(false)}>
						{sending ? m.cms_saving() : m.cms_subscribers_send_now()}
					</Button>
				</Inline>
				{#if sendResult}
					<p class="type-body" role="status">{sendResult}</p>
				{/if}
			</Card>
		{/if}

		<IndexTable
			caption={m.cms_subscribers()}
			{columns}
			rows={data.subscribers}
			getKey={(s) => s.id}
			search={false}
		>
			{#snippet empty()}
				<EmptyState class="border-0" title={m.cms_subscribers()} description={m.cms_subscribers_empty()} />
			{/snippet}
		</IndexTable>
	</Stack>
</Page>
