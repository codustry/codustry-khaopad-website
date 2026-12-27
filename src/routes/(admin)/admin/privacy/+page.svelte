<script lang="ts">
	import { enhance } from '$app/forms';
	import { Download, FileJson } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Badge, Button, Input } from '$lib/components/ui';
	import {
		Banner,
		Card,
		EmptyState,
		Field,
		IndexTable,
		Page,
		confirmAction,
		type Column,
		type Filter,
	} from '$lib/components/admin';
	import { page } from '$app/state';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	type Row = PageData['rows'][number];

	const sourceLabel: Record<string, () => string> = {
		banner: m.admin_privacy_source_banner,
		footer: m.admin_privacy_source_footer,
		account: m.admin_privacy_source_account,
		checkout: m.admin_privacy_source_checkout,
		unsubscribe: m.admin_privacy_source_unsubscribe,
		admin: m.admin_privacy_source_admin,
	};
	const actionLabel: Record<string, () => string> = {
		granted: m.admin_privacy_action_granted,
		withdrawn: m.admin_privacy_action_withdrawn,
		partial: m.admin_privacy_action_partial,
	};

	const filters: Filter[] = [
		{
			param: 'source',
			label: m.admin_privacy_filter_source(),
			options: Object.entries(sourceLabel).map(([value, label]) => ({ value, label: label() })),
		},
		{
			param: 'action',
			label: m.admin_privacy_filter_action(),
			options: Object.entries(actionLabel).map(([value, label]) => ({ value, label: label() })),
		},
	];

	const columns: Column<Row>[] = [
		{ key: 'time', header: m.admin_privacy_col_time(), cell: timeCell },
		{ key: 'subject', header: m.admin_privacy_col_subject(), cell: subjectCell },
		{ key: 'action', header: m.admin_privacy_col_action(), cell: actionCell },
		{ key: 'choices', header: m.admin_privacy_col_choices(), cell: choicesCell },
		{ key: 'source', header: m.admin_privacy_col_source(), cell: sourceCell },
		{ key: 'policy', header: m.admin_privacy_col_policy(), cell: policyCell, mobile: 'end' },
	];

	const csvHref = $derived(`/admin/privacy/consent.csv${page.url.search}`);

	const fmt = $derived(
		new Intl.DateTimeFormat(getLocale() === 'th' ? 'th-TH' : 'en-GB', {
			dateStyle: 'medium',
			timeStyle: 'short',
		}),
	);

	function choices(r: Row): Array<{ label: string; on: boolean }> {
		const out: Array<{ label: string; on: boolean }> = [];
		const push = (label: string, v: boolean | null) => {
			if (v !== null) out.push({ label, on: v });
		};
		push(m.cookie_cat_analytics(), r.analytics);
		push(m.cookie_cat_marketing(), r.marketing);
		push(m.cookie_cat_personalisation(), r.personalisation);
		push(m.account_marketing_email(), r.channelEmail);
		push(m.account_marketing_line(), r.channelLine);
		push(m.account_marketing_sms(), r.channelSms);
		return out;
	}

	let dsrEmail = $state('');
	let eraseForm = $state<HTMLFormElement | null>(null);
	async function erase() {
		if (!dsrEmail.includes('@')) return;
		const ok = await confirmAction({
			title: m.admin_privacy_dsr_erase_title(),
			body: m.admin_privacy_dsr_erase_confirm({ email: dsrEmail }),
			confirmLabel: m.admin_privacy_dsr_erase(),
			tone: 'critical',
		});
		if (ok) eraseForm?.requestSubmit();
	}
</script>

{#snippet timeCell(r: Row)}
	<span class="text-xs tabular-nums">{fmt.format(new Date(r.createdAt))}</span>
{/snippet}
{#snippet subjectCell(r: Row)}
	<span class="block text-xs">
		{r.userId
			? m.admin_privacy_user()
			: r.emailHash
				? m.admin_privacy_customer()
				: m.admin_privacy_anonymous()}
	</span>
	<span class="block font-mono text-xs text-muted-foreground"
		>{(r.userId ?? r.emailHash ?? r.anonId ?? '').slice(0, 16)}</span
	>
{/snippet}
{#snippet actionCell(r: Row)}
	<Badge
		variant={r.action === 'granted' ? 'default' : r.action === 'withdrawn' ? 'secondary' : 'outline'}
		>{actionLabel[r.action]?.() ?? r.action}</Badge
	>
{/snippet}
{#snippet choicesCell(r: Row)}
	<span class="flex flex-wrap gap-x-3 gap-y-1 text-xs">
		{#each choices(r) as c (c.label)}
			<span class={c.on ? 'text-foreground' : 'text-muted-foreground line-through'}>{c.label}</span>
		{/each}
	</span>
{/snippet}
{#snippet sourceCell(r: Row)}
	<span class="text-xs">{sourceLabel[r.source]?.() ?? r.source}</span>
{/snippet}
{#snippet policyCell(r: Row)}
	<span class="font-mono text-xs">v{r.policyVersion}</span>
{/snippet}

<svelte:head>
	<title>{m.cms_privacy()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="wide"
	title={m.cms_privacy()}
	description={m.admin_privacy_help()}
	secondaryActions={[{ label: m.admin_privacy_export_csv(), href: csvHref, icon: Download }]}
>
	<div class="space-y-[var(--admin-space-section)]">
		<IndexTable
			caption={m.admin_privacy_records()}
			{columns}
			rows={data.rows}
			getKey={(r) => r.id}
			{filters}
			searchPlaceholder={m.admin_privacy_filter_subject()}
			page={data.page}
			pageSize={data.pageSize}
			total={data.total}
		>
			{#snippet empty()}
				<EmptyState class="border-0" title={m.admin_privacy_empty()} />
			{/snippet}
		</IndexTable>

		<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2">
			<Card title={m.admin_privacy_settings()} id="privacy-settings-card">
				<form method="POST" action="?/settings" use:enhance class="space-y-4">
					{#if form?.settingsSaved}
						<Banner tone="success">{m.admin_privacy_saved()}</Banner>
					{/if}
					<Field
						label={m.admin_privacy_policy_version()}
						help={m.admin_privacy_policy_version_help()}
						error={form?.settingsError === 'version' ? m.admin_privacy_invalid_version() : null}
					>
						{#snippet control(a)}
							<Input
								id={a.id}
								aria-describedby={a.describedBy}
								aria-invalid={a.invalid}
								name="policy_version"
								value={data.settings.policyVersion}
								maxlength={32}
								required
							/>
						{/snippet}
					</Field>
					<Field
						label={m.admin_privacy_retention()}
						help={m.admin_privacy_retention_help()}
						error={form?.settingsError === 'retention' ? m.admin_privacy_retention_help() : null}
					>
						{#snippet control(a)}
							<Input
								id={a.id}
								aria-describedby={a.describedBy}
								aria-invalid={a.invalid}
								name="retention_days"
								type="number"
								min={data.limits.min}
								max={data.limits.max}
								value={String(data.settings.retentionDays)}
								required
							/>
						{/snippet}
					</Field>
					<Button type="submit">{m.admin_privacy_save()}</Button>
				</form>
			</Card>

			<Card title={m.admin_privacy_dsr()} description={m.admin_privacy_dsr_help()} id="privacy-dsr-card">
				<div class="space-y-4">
					{#if form?.dsrErased}
						<Banner tone="success">
							<p>{m.admin_privacy_dsr_erased({ count: String(form.dsrErased.erased) })}</p>
							{#if form.dsrErased.retained.length > 0}
								<p class="mt-1 text-xs font-medium">{m.admin_privacy_dsr_retained()}</p>
								<ul class="list-disc pl-5 text-xs">
									{#each form.dsrErased.retained as r (r.id)}
										<li>{r.note}</li>
									{/each}
								</ul>
							{/if}
						</Banner>
					{/if}
					<form
						bind:this={eraseForm}
						method="POST"
						action="?/erase"
						use:enhance
						onsubmit={(e) => {
							if (!dsrEmail.includes('@')) e.preventDefault();
						}}
						class="space-y-4"
					>
						<Field
							label={m.admin_privacy_dsr_email()}
							error={form?.dsrError === 'email' ? m.admin_privacy_dsr_invalid() : null}
						>
							{#snippet control(a)}
								<Input
									id={a.id}
									aria-describedby={a.describedBy}
									aria-invalid={a.invalid}
									name="email"
									type="email"
									autocomplete="off"
									bind:value={dsrEmail}
									required
								/>
							{/snippet}
						</Field>
						<div class="flex flex-wrap gap-2">
							<Button
								variant="outline"
								href={dsrEmail.includes('@')
									? `/admin/privacy/export?email=${encodeURIComponent(dsrEmail.trim())}`
									: undefined}
								aria-disabled={!dsrEmail.includes('@')}
								data-sveltekit-preload-data="off"
								data-sveltekit-reload
							>
								<FileJson class="mr-2 h-4 w-4" />
								{m.admin_privacy_dsr_export()}
							</Button>
							<Button type="button" variant="outline" class="text-destructive" onclick={erase}>
								{m.admin_privacy_dsr_erase()}
							</Button>
						</div>
					</form>
				</div>
			</Card>
		</div>
	</div>
</Page>
