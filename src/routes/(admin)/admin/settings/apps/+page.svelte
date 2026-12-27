<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Page, Card, StatusBadge, EmptyState } from '$lib/components/admin';
	import { ChevronRight, KeyRound, Plug, Webhook } from '@lucide/svelte';
	import { CONNECTOR_STATUS, CAPABILITY_LABEL, fmtTime, statusOf } from './labels';

	let {
		data
	}: {
		data: {
			cards: {
				kind: string;
				name: string;
				description: string;
				capabilities: string[];
				status: string;
				lastActivityAt: string | null;
				errors24h: number;
			}[];
		};
	} = $props();

	const locale = getLocale();
</script>

<svelte:head>
	<title>{m.admin_apps_title()} — {adminBrand()}</title>
</svelte:head>

<Page width="narrow" title={m.admin_apps_title()} description={m.admin_apps_help()} backHref={resolve('/(admin)/admin/settings')} backLabel={m.cms_settings()}>
	<div class="space-y-[var(--admin-space-section)]">
		{#if data.cards.length === 0}
			<EmptyState icon={Plug} title={m.admin_apps_not_connected_help()} />
		{:else}
			<ul class="grid gap-4 md:grid-cols-2">
				{#each data.cards as card (card.kind)}
					{@const st = statusOf(CONNECTOR_STATUS, card.status)}
					<li>
						<a
							href={resolve('/(admin)/admin/settings/apps/[kind]', { kind: card.kind })}
							class="group block h-full rounded-lg border border-border bg-card p-4 transition-colors hover:border-foreground/30 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
						>
							<div class="flex items-start justify-between gap-3">
								<div class="min-w-0">
									<h2 class="text-base font-semibold text-foreground">{card.name}</h2>
									<p class="mt-1 text-sm text-muted-foreground">{card.description}</p>
								</div>
								<StatusBadge status={card.status} label={st.label()} tone={st.tone} />
							</div>
							<ul class="mt-3 flex flex-wrap gap-1.5" aria-label={m.admin_apps_capabilities()}>
								{#each card.capabilities as cap (cap)}
									<li class="rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
										{CAPABILITY_LABEL[cap]?.() ?? cap}
									</li>
								{/each}
							</ul>
							<dl class="mt-4 grid grid-cols-1 gap-1 text-xs text-muted-foreground sm:grid-cols-2">
								<div>
									<dt class="inline">{m.admin_apps_last_activity()}:</dt>
									<dd class="inline text-foreground">
										{card.lastActivityAt ? fmtTime(card.lastActivityAt, locale) : m.admin_apps_never()}
									</dd>
								</div>
								<div>
									<dt class="sr-only">{m.admin_apps_problems()}</dt>
									<dd class={card.errors24h > 0 ? 'font-medium text-destructive' : ''}>
										{card.errors24h > 0
											? m.admin_apps_errors_24h({ count: card.errors24h })
											: m.admin_apps_no_errors()}
									</dd>
								</div>
							</dl>
							<span class="mt-3 inline-flex items-center gap-1 text-sm font-medium text-foreground">
								{m.admin_apps_open()}
								<ChevronRight class="size-4 transition-transform group-hover:translate-x-0.5" aria-hidden="true" />
							</span>
						</a>
					</li>
				{/each}
			</ul>
		{/if}

		<Card title={m.admin_apps_dev_title()} description={m.admin_apps_dev_help()}>
			<div class="flex flex-wrap gap-2">
				<a
					href={resolve('/(admin)/admin/api-keys')}
					class="type-body inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 hover:bg-muted md:min-h-9"
				>
					<KeyRound class="size-4" aria-hidden="true" />{m.cms_api_keys()}
				</a>
				<a
					href={resolve('/(admin)/admin/webhooks')}
					class="type-body inline-flex min-h-11 items-center gap-2 rounded-md border border-border px-3 hover:bg-muted md:min-h-9"
				>
					<Webhook class="size-4" aria-hidden="true" />{m.cms_webhooks()}
				</a>
			</div>
		</Card>
	</div>
</Page>
