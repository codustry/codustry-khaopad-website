<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Button } from '$lib/components/ui';
	import { Page, Card, StatusBadge, EmptyState, enhanceWithToast } from '$lib/components/admin';
	import { CircleCheck } from '@lucide/svelte';
	import { JOB_STATUS, fmtTime, statusOf } from '../../labels';

	type Job = {
		id: string;
		kind: string;
		status: string;
		attempts: number;
		lastError: string | null;
		nextAttemptAt: string;
		updatedAt: string;
	};
	type LogRow = {
		id: string;
		direction: 'inbound' | 'outbound';
		action: string;
		result: string;
		externalId: string | null;
		detail: string | null;
		createdAt: string;
	};
	let {
		data
	}: {
		data: {
			kind: string;
			name: string;
			connected: boolean;
			errorsOnly: boolean;
			inbox: Job[];
			jobs: Job[];
			log: LogRow[];
		};
	} = $props();

	const locale = getLocale();
	const base = $derived(resolve('/(admin)/admin/settings/apps/[kind]/activity', { kind: data.kind }));
	const RESULT_TONE: Record<string, 'success' | 'info' | 'neutral' | 'critical'> = {
		created: 'success',
		applied: 'success',
		replayed: 'info',
		skipped: 'neutral',
		error: 'critical'
	};
</script>

<svelte:head>
	<title>{m.admin_apps_activity()} — {data.name} — {adminBrand()}</title>
</svelte:head>

<Page
	width="narrow"
	title={`${m.admin_apps_activity()}: ${data.name}`}
	description={m.admin_apps_activity_help()}
	backHref={resolve('/(admin)/admin/settings/apps/[kind]', { kind: data.kind })}
	backLabel={data.name}
>
	<div class="space-y-[var(--admin-space-section)]">
		{#if data.connected}
			<Card title={m.admin_apps_inbox_title()} description={m.admin_apps_inbox_help()}>
				{#if data.inbox.length === 0}
					<p class="flex items-center gap-2 text-sm text-muted-foreground">
						<CircleCheck class="size-4" aria-hidden="true" />{m.admin_apps_inbox_empty()}
					</p>
				{:else}
					<ul class="divide-y divide-border">
						{#each data.inbox as job (job.id)}
							{@const js = statusOf(JOB_STATUS, job.status)}
							<li class="flex flex-col gap-2 py-3 sm:flex-row sm:items-start sm:justify-between">
								<div class="min-w-0 space-y-1 text-sm">
									<div class="flex flex-wrap items-center gap-2">
										<span class="font-mono text-xs">{job.kind}</span>
										<StatusBadge status={job.status} label={js.label()} tone={js.tone} />
										<span class="text-xs text-muted-foreground">
											{m.admin_apps_col_attempts()}: {job.attempts} · {fmtTime(job.updatedAt, locale)}
										</span>
									</div>
									<p class="break-words text-muted-foreground">{job.lastError}</p>
								</div>
								<div class="flex shrink-0 gap-2">
									<form
										method="POST"
										action="?/retry"
										use:enhance={enhanceWithToast({ success: m.admin_apps_retried() })}
									>
										<input type="hidden" name="jobId" value={job.id} />
										<Button type="submit" size="sm">{m.admin_apps_retry()}</Button>
									</form>
									<form
										method="POST"
										action="?/dismiss"
										use:enhance={enhanceWithToast({ success: m.admin_apps_dismissed() })}
									>
										<input type="hidden" name="jobId" value={job.id} />
										<Button type="submit" size="sm" variant="outline">{m.admin_apps_dismiss()}</Button>
									</form>
								</div>
							</li>
						{/each}
					</ul>
				{/if}
			</Card>

			<Card title={m.admin_apps_jobs_title()} flush>
				{#if data.jobs.length === 0}
					<p class="px-4 pb-4 text-sm text-muted-foreground">{m.admin_apps_jobs_empty()}</p>
				{:else}
					<div class="overflow-x-auto">
						<table class="w-full text-sm">
							<thead class="text-left text-xs text-muted-foreground">
								<tr>
									<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_time()}</th>
									<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_job()}</th>
									<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_status()}</th>
									<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_attempts()}</th>
								</tr>
							</thead>
							<tbody class="divide-y divide-border">
								{#each data.jobs as job (job.id)}
									{@const js = statusOf(JOB_STATUS, job.status)}
									<tr>
										<td class="whitespace-nowrap px-4 py-2">{fmtTime(job.updatedAt, locale)}</td>
										<td class="px-4 py-2 font-mono text-xs">{job.kind}</td>
										<td class="px-4 py-2"><StatusBadge status={job.status} label={js.label()} tone={js.tone} /></td>
										<td class="px-4 py-2">{job.attempts}</td>
									</tr>
								{/each}
							</tbody>
						</table>
					</div>
				{/if}
			</Card>
		{/if}

		<Card title={m.admin_apps_log_title()} flush>
			{#snippet action()}
				{#if data.errorsOnly}
					<a class="text-sm underline underline-offset-2" href={base}>{m.admin_apps_show_all()}</a>
				{:else}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- `base` is resolved; this only adds a query -->
					<a class="text-sm underline underline-offset-2" href={`${base}?errors=1`}>{m.admin_apps_errors_only()}</a>
				{/if}
			{/snippet}
			{#if data.log.length === 0}
				<div class="px-4 pb-4">
					<EmptyState size="sm" title={m.admin_apps_log_empty()} />
				</div>
			{:else}
				<div class="overflow-x-auto">
					<table class="w-full text-sm">
						<thead class="text-left text-xs text-muted-foreground">
							<tr>
								<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_time()}</th>
								<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_action()}</th>
								<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_result()}</th>
								<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_ref()}</th>
								<th scope="col" class="px-4 py-2 font-medium">{m.admin_apps_col_detail()}</th>
							</tr>
						</thead>
						<tbody class="divide-y divide-border">
							{#each data.log as row (row.id)}
								<tr>
									<td class="whitespace-nowrap px-4 py-2">{fmtTime(row.createdAt, locale)}</td>
									<td class="px-4 py-2">
										<span class="text-xs text-muted-foreground">
											{row.direction === 'inbound'
												? m.admin_apps_direction_inbound()
												: m.admin_apps_direction_outbound()}
										</span>
										<span class="font-mono text-xs">{row.action}</span>
									</td>
									<td class="px-4 py-2">
										<StatusBadge status={row.result} label={row.result} tone={RESULT_TONE[row.result] ?? 'neutral'} />
									</td>
									<td class="px-4 py-2 font-mono text-xs">{row.externalId ?? ''}</td>
									<td class="max-w-xs truncate px-4 py-2 text-muted-foreground" title={row.detail ?? ''}>
										{row.detail ?? ''}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</Card>
	</div>
</Page>
