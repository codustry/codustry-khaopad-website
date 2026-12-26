<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button } from '$lib/components/ui';
	import { confirmSubmit, PageShell, PageHeader, StatusBadge } from '$lib/components/admin';
	import { Webhook } from '@lucide/svelte';
	import type {
		WebhookDeliveryRecord,
		WebhookDeliveryStatus,
		WebhookEvent,
		WebhookRecord,
	} from '$lib/server/content/types';

	let {
		data,
		form,
	}: {
		data: {
			webhooks: WebhookRecord[];
			knownEvents: WebhookEvent[];
			deliveries: DeliveryRow[];
			problemsOnly: boolean;
		};
		form: { ok?: boolean; error?: string; webhookId?: string } | null;
	} = $props();

	type DeliveryRow = Pick<
		WebhookDeliveryRecord,
		| 'id'
		| 'webhookId'
		| 'event'
		| 'eventId'
		| 'status'
		| 'attempt'
		| 'responseStatus'
		| 'responseExcerpt'
		| 'nextAttemptAt'
		| 'createdAt'
		| 'updatedAt'
	>;

	const STATUS_LABEL: Record<WebhookDeliveryStatus, () => string> = {
		pending: m.cms_webhooks_status_pending,
		succeeded: m.cms_webhooks_status_succeeded,
		failed: m.cms_webhooks_status_failed,
		dead: m.cms_webhooks_status_dead,
	};

	const webhookLabel = $derived(new Map(data.webhooks.map((w) => [w.id, w.label])));

	let createOpen = $state(false);
	let editingId = $state<string | null>(null);

	function fmt(iso: string): string {
		const d = new Date(iso);
		if (Number.isNaN(d.getTime())) return iso;
		return d.toLocaleString();
	}

	function startCreate() {
		createOpen = true;
		editingId = null;
	}
	function startEdit(id: string) {
		editingId = id;
		createOpen = false;
	}
</script>

<svelte:head>
	<title>{m.cms_webhooks()} — {adminBrand()}</title>
</svelte:head>

<PageShell>
	<PageHeader title={m.cms_webhooks()} description={m.cms_webhooks_help()} icon={Webhook}>
		{#snippet actions()}
			<Button type="button" onclick={startCreate}>{m.cms_webhooks_new()}</Button>
		{/snippet}
	</PageHeader>

	<div class="space-y-6">
		{#if form?.error}
			<div role="alert" class="rounded-md bg-destructive/10 p-3 text-sm text-destructive">
				{form.error}
			</div>
		{/if}

		{#if form?.ok && form.webhookId}
			<div
				class="rounded-md border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm dark:border-emerald-900 dark:bg-emerald-950/30"
			>
				<p class="font-medium text-emerald-900 dark:text-emerald-100">
					{m.cms_webhooks_created()}
				</p>
				<p class="mt-1 text-xs text-emerald-800 dark:text-emerald-200">
					{m.cms_webhooks_secret_hint()}
				</p>
			</div>
		{/if}

		{#if createOpen}
			<form
				method="POST"
				action="?/create"
				use:enhance={() =>
					async ({ update, result }) => {
						await update();
						if (result.type === 'success') createOpen = false;
					}}
				class="space-y-4 rounded-lg border border-border bg-muted/20 p-4"
			>
				<h2 class="font-semibold">{m.cms_webhooks_new()}</h2>
				<div class="grid gap-3 sm:grid-cols-2">
					<label class="block">
						<span class="text-xs font-medium">{m.cms_webhooks_label()}</span>
						<input
							name="label"
							required
							class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
						/>
					</label>
					<label class="block">
						<span class="text-xs font-medium">{m.cms_webhooks_url()}</span>
						<input
							name="url"
							type="url"
							required
							placeholder="https://example.com/hook"
							class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
						/>
					</label>
				</div>
				<fieldset class="block">
					<legend class="mb-1 text-xs font-medium">{m.cms_webhooks_events()}</legend>
					<div class="flex flex-wrap gap-2">
						{#each data.knownEvents as event (event)}
							<label
								class="inline-flex items-center gap-1.5 rounded-md border border-input px-2 py-1 text-xs"
							>
								<input type="checkbox" name="events" value={event} class="h-3.5 w-3.5" />
								<code>{event}</code>
							</label>
						{/each}
					</div>
				</fieldset>
				<Button type="submit">{m.cms_webhooks_create()}</Button>
			</form>
		{/if}

		{#if data.webhooks.length === 0}
			<div class="rounded-lg border border-dashed border-border p-8 text-center">
				<p class="text-sm text-muted-foreground">{m.cms_webhooks_empty()}</p>
			</div>
		{:else}
			<div class="space-y-2">
				{#each data.webhooks as wh (wh.id)}
					<div class="rounded-md border border-border">
						<div class="flex items-center gap-3 rounded-t-md bg-muted/20 px-4 py-3">
							<StatusBadge
								status={wh.enabled ? 'active' : 'archived'}
								label={wh.enabled ? m.cms_webhooks_enabled() : m.cms_webhooks_disabled()}
							/>
							<div class="min-w-0 flex-1">
								<div class="truncate text-sm font-medium">{wh.label}</div>
								<code class="block truncate font-mono text-xs text-muted-foreground">
									{wh.url}
								</code>
							</div>
							<div class="flex items-center gap-2">
								<Button
									type="button"
									variant="outline"
									size="sm"
									onclick={() => (editingId === wh.id ? (editingId = null) : startEdit(wh.id))}
								>
									{editingId === wh.id ? m.cms_cancel() : m.cms_edit_article()}
								</Button>
								<form
									method="POST"
									action="?/delete"
									use:enhance={confirmSubmit({ title: m.admin_delete_named_confirm({ name: wh.url }), body: m.admin_delete_cannot_undo(), confirmLabel: m.cms_delete(), tone: 'critical' })}
								>
									<input type="hidden" name="id" value={wh.id} />
									<Button type="submit" variant="destructive" size="sm">
										{m.cms_delete()}
									</Button>
								</form>
							</div>
						</div>
						<div
							class="flex flex-wrap items-center gap-2 bg-background px-4 py-2.5 text-xs text-muted-foreground"
						>
							<span>{m.cms_webhooks_subscribed()}:</span>
							{#each wh.events as event (event)}
								<code class="rounded bg-muted px-1.5 py-0.5">{event}</code>
							{/each}
							<span class="ml-auto">{fmt(wh.createdAt)}</span>
						</div>
						{#if editingId === wh.id}
							<form
								method="POST"
								action="?/update"
								use:enhance={() =>
									async ({ update, result }) => {
										await update();
										if (result.type === 'success') editingId = null;
									}}
								class="space-y-3 border-t border-border p-4"
							>
								<input type="hidden" name="id" value={wh.id} />
								<div class="grid gap-3 sm:grid-cols-2">
									<label class="block">
										<span class="text-xs font-medium">{m.cms_webhooks_label()}</span>
										<input
											name="label"
											value={wh.label}
											required
											class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm"
										/>
									</label>
									<label class="block">
										<span class="text-xs font-medium">{m.cms_webhooks_url()}</span>
										<input
											name="url"
											type="url"
											value={wh.url}
											required
											class="mt-1 w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-sm"
										/>
									</label>
								</div>
								<fieldset>
									<legend class="mb-1 text-xs font-medium">{m.cms_webhooks_events()}</legend>
									<div class="flex flex-wrap gap-2">
										{#each data.knownEvents as event (event)}
											<label
												class="inline-flex items-center gap-1.5 rounded-md border border-input px-2 py-1 text-xs"
											>
												<input
													type="checkbox"
													name="events"
													value={event}
													checked={wh.events.includes(event)}
													class="h-3.5 w-3.5"
												/>
												<code>{event}</code>
											</label>
										{/each}
									</div>
								</fieldset>
								<label class="inline-flex items-center gap-2 text-xs">
									<input type="checkbox" name="enabled" checked={wh.enabled} class="h-4 w-4" />
									{m.cms_webhooks_enabled_label()}
								</label>
								<div class="flex gap-2">
									<Button type="submit">{m.cms_save()}</Button>
								</div>
							</form>
							<form
								method="POST"
								action="?/rotate"
								use:enhance={confirmSubmit({ title: m.cms_webhooks_rotate_confirm(), tone: 'critical' })}
								class="px-4 pb-4"
							>
								<input type="hidden" name="id" value={wh.id} />
								<Button type="submit" variant="outline" size="sm">
									{m.cms_webhooks_rotate()}
								</Button>
							</form>
							<details class="px-4 pb-4 text-xs text-muted-foreground">
								<summary class="cursor-pointer">{m.cms_webhooks_show_secret()}</summary>
								<code class="mt-2 block break-all rounded bg-muted px-3 py-2">
									{wh.secret}
								</code>
							</details>
						{/if}
					</div>
				{/each}
			</div>
		{/if}

		<section class="space-y-3">
			<div class="flex flex-wrap items-center gap-3">
				<h2 class="font-semibold">{m.cms_webhooks_deliveries()}</h2>
				<!-- Segmented filter: 44px tap targets on phones. -->
				<nav
					aria-label={m.cms_webhooks_deliveries()}
					class="inline-flex overflow-hidden rounded-[var(--admin-radius-control)] border border-input"
				>
					<a
						href={resolve('/(admin)/admin/webhooks')}
						class={[
							'type-body inline-flex min-h-11 items-center px-3 md:min-h-8',
							!data.problemsOnly ? 'bg-foreground text-background type-medium' : 'bg-card hover:bg-muted'
						]}
						aria-current={!data.problemsOnly ? 'page' : undefined}
					>
						{m.cms_webhooks_deliveries_all()}
					</a>
					<a
						href={resolve('/(admin)/admin/webhooks?deliveries=problems')}
						class={[
							'type-body inline-flex min-h-11 items-center border-l border-input px-3 md:min-h-8',
							data.problemsOnly ? 'bg-foreground text-background type-medium' : 'bg-card hover:bg-muted'
						]}
						aria-current={data.problemsOnly ? 'page' : undefined}
					>
						{m.cms_webhooks_deliveries_problems()}
					</a>
				</nav>
			</div>
			<p class="text-xs text-muted-foreground">{m.cms_webhooks_deliveries_help()}</p>
			{#if data.deliveries.length === 0}
				<p class="text-sm text-muted-foreground">{m.cms_webhooks_deliveries_empty()}</p>
			{:else}
				<div class="overflow-x-auto rounded-md border border-border">
					<table class="w-full text-left text-xs">
						<thead class="bg-muted/20 text-muted-foreground">
							<tr>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_time()}</th>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_webhook()}</th>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_event()}</th>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_status()}</th>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_attempts()}</th>
								<th class="px-3 py-2 font-medium">{m.cms_webhooks_col_response()}</th>
								<th class="px-3 py-2"></th>
							</tr>
						</thead>
						<tbody>
							{#each data.deliveries as d (d.id)}
								<tr class="border-t border-border align-top">
									<td class="whitespace-nowrap px-3 py-2">{fmt(d.createdAt)}</td>
									<td class="px-3 py-2">{webhookLabel.get(d.webhookId) ?? d.webhookId}</td>
									<td class="px-3 py-2">
										<code>{d.event}</code>
										<code class="block text-xs text-muted-foreground" title="X-Khaopad-Event-Id">
											{d.eventId}
										</code>
									</td>
									<td class="px-3 py-2">
										<StatusBadge
											status={d.status}
											tone={d.status === 'dead' ? 'danger' : undefined}
											label={STATUS_LABEL[d.status]()}
										/>
										{#if d.status === 'pending' && d.nextAttemptAt}
											<span class="mt-1 block text-muted-foreground">
												{m.cms_webhooks_next_attempt({ time: fmt(d.nextAttemptAt) })}
											</span>
										{/if}
									</td>
									<td class="px-3 py-2">{d.attempt}</td>
									<td class="max-w-xs px-3 py-2">
										{#if d.responseStatus !== null}<code>{d.responseStatus}</code>{/if}
										{#if d.responseExcerpt}
											<span class="block truncate text-muted-foreground" title={d.responseExcerpt}>
												{d.responseExcerpt}
											</span>
										{/if}
									</td>
									<td class="px-3 py-2 text-right">
										{#if d.status !== 'pending'}
											<form method="POST" action="?/redeliver" use:enhance>
												<input type="hidden" name="id" value={d.id} />
												<Button type="submit" variant="outline" size="sm">
													{d.status === 'succeeded'
														? m.cms_webhooks_redeliver()
														: m.cms_webhooks_retry_now()}
												</Button>
											</form>
										{/if}
									</td>
								</tr>
							{/each}
						</tbody>
					</table>
				</div>
			{/if}
		</section>
	</div>
</PageShell>
