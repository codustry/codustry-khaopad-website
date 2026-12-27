<script lang="ts">
	/**
	 * The admin dashboard.
	 *
	 * ## The ordering principle
	 *
	 * Act first, context second, reference last. The page is three bands:
	 *
	 *   1. NEEDS YOU  — work items. Drafts, the scheduled queue, and the
	 *                   searches that returned nothing (each one a brief
	 *                   for an article that does not exist yet).
	 *   2. REACH      — is the site growing? Views with a direction of
	 *                   travel, the daily trend, and the articles that
	 *                   produced it.
	 *   3. REFERENCE  — translation coverage when it is incomplete, and
	 *                   the audit feed. Neither is news; both are useful
	 *                   to look up.
	 *
	 * ## What was removed, and why
	 *
	 * The previous version showed six equal-weight counters. `Articles`
	 * was printed twice (as the headline's sub-line AND its own tile);
	 * `Media Files` and `Users` drive no decision from a dashboard and
	 * live on their own pages; and `Published` was the page's biggest
	 * number despite being a stock that only moves when you move it —
	 * it cannot be news. Total views, the one number an operator
	 * actually checks, was absent entirely.
	 *
	 * The test each surviving number has to pass: what would an operator
	 * DO differently on seeing it change?
	 */
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { variantLabel } from '$lib/shop/variant-label';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Badge, Button } from '$lib/components/ui';
	import { TrendChart, Sparkline } from '$lib/components/admin';
	import {
		Badge as StatusBadge,
		Card,
		EmptyState,
		LinkAction,
		List,
		ListRow,
		Page,
		Stack,
		StatCard
	} from '$lib/components/admin/kit';
	import { formatMoney, formatNumber, formatRelativeTime } from '$lib/i18n/format';
	import { auditEntityLabel, auditVerbLabel } from '$lib/admin/audit-label';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();
	const money = (satang: number) => formatMoney(satang, getLocale());

	const stats = $derived(data.stats);
	const drafts = $derived(data.drafts);
	const scheduled = $derived(data.scheduled);
	const coverage = $derived(data.coverage);
	const activity = $derived(data.activity);

	/** A site with nothing published yet gets a single instruction, not 8 empty panels. */
	const isFreshInstall = $derived(stats.total === 0);

	// ── Reach ────────────────────────────────────────────────
	const views = $derived(data.viewsCompared);
	const hasViews = $derived((views?.current ?? 0) > 0);

	/**
	 * Percentage change vs the previous 30 days, or `null` when there is
	 * no basis for one. The loader already reports `previous: null` for a
	 * window with no data, because "+100% on zero" is not a fact.
	 */
	const viewsDelta = $derived.by(() => {
		if (!views || views.previous === null || views.previous === 0) return null;
		return Math.round(((views.current - views.previous) / views.previous) * 100);
	});

	const deltaTone = $derived(
		viewsDelta === null ? 'neutral' : viewsDelta > 0 ? 'good' : viewsDelta < 0 ? 'warn' : 'neutral'
	);

	/** Locale-aware thousands separators; `964` reads worse as `964` at 4+ digits. */
	function num(n: number): string {
		return formatNumber(n, getLocale());
	}

	const relativeTime = (iso: string | null) => formatRelativeTime(iso, getLocale());

	/** Map an audit action verb to a Badge variant. */
	function actionVariant(action: string): 'default' | 'secondary' | 'destructive' | 'outline' {
		const verb = action.split('.').pop() ?? '';
		if (/^(create|accept|publish)/.test(verb)) return 'default';
		if (/^(delete|revoke|unpublish)/.test(verb)) return 'destructive';
		return 'secondary';
	}

	/** Best-effort label for an audit row. */
	function entityLabel(row: (typeof activity)[number]): string {
		const md = row.metadata;
		if (md && typeof md === 'object' && 'title' in md && typeof md.title === 'string') {
			return md.title;
		}
		if (md && typeof md === 'object' && 'slug' in md && typeof md.slug === 'string') {
			return md.slug;
		}
		if (md && typeof md === 'object' && 'code' in md && typeof md.code === 'string' && md.code) {
			return `${auditEntityLabel(row.entityType)} ${md.code}`;
		}
		return auditEntityLabel(row.entityType);
	}

	function pct(part: number, total: number): number {
		if (total === 0) return 0;
		return Math.round((part / total) * 100);
	}

	/**
	 * Coverage is shown only when a locale is BEHIND. At 100% it is a
	 * congratulation, not information, and a permanently-green bar
	 * teaches the eye to skip that region of the page.
	 */
	const coverageIncomplete = $derived(
		coverage.total > 0 && (coverage.en < coverage.total || coverage.th < coverage.total)
	);
</script>

<svelte:head>
	<title>{m.cms_dashboard()} — {adminBrand()}</title>
</svelte:head>

<!--
	Admin kit: every card is the kit Card (16px title, 13px description),
	every list a List of ListRows (body-size title, 13px meta), every
	"View all" a LinkAction, every number a StatCard. Band headings are
	help-sized labels, not 12px uppercase.
-->
{#snippet band(title: string)}
	<h2 class="type-help type-medium ink-subdued">{title}</h2>
{/snippet}

{#snippet viewAll(href: string)}
	<LinkAction {href}>{m.cms_dashboard_view_all()}</LinkAction>
{/snippet}

<Page
	width="wide"
	title={m.cms_dashboard()}
	description={m.cms_dashboard_welcome()}
	primaryAction={data.shop
		? { label: m.shop_dashboard_view_orders(), href: resolve('/(admin)/admin/shop/orders') }
		: { label: m.cms_quick_new_article(), href: resolve('/(admin)/admin/articles/new') }}
	secondaryActions={data.shop
		? [{ label: m.cms_quick_new_article(), href: resolve('/(admin)/admin/articles/new') }]
		: []}
>
	{#if isFreshInstall}
		<!--
			A brand-new install used to render eight panels, six of them
			empty — which reads as a broken deployment rather than a new
			one. One instruction is more useful and more honest.
		-->
		<EmptyState title={m.cms_dashboard_start_title()} description={m.cms_dashboard_start_body()}>
			{#snippet action()}
				<Button href={resolve('/(admin)/admin/articles/new')}>
					{m.cms_quick_new_article()}
				</Button>
			{/snippet}
		</EmptyState>
	{:else}
		<Stack gap="section" class="gap-8">
			<!-- Shop (#160 C9): plugin-gated, admin+ — data.shop is null otherwise.
			     First when present: a shop owner opens the dashboard for today's
			     orders, so they lead instead of sitting below the article widgets. -->
			{#if data.shop}
				<Stack as="section" gap="tight">
					{@render band(m.shop_dashboard_title())}
					<div class="grid grid-cols-2 gap-[var(--admin-space-section)] sm:grid-cols-4">
						<StatCard
							label={m.shop_dashboard_orders_today()}
							value={data.shop.today.orders}
							lead={data.shop.today.orders > 0}
						/>
						<StatCard label={m.shop_dashboard_revenue_today()} value={money(data.shop.today.revenueSatang)} />
						<StatCard label={m.shop_dashboard_orders_7d()} value={data.shop.week.orders} />
						<StatCard label={m.shop_dashboard_revenue_7d()} value={money(data.shop.week.revenueSatang)} />
					</div>

					<div class="grid gap-[var(--admin-space-section)] [&>*]:min-w-0 lg:grid-cols-2">
						<Card title={m.shop_dashboard_recent_orders()} flush>
							{#snippet action()}{@render viewAll(resolve('/(admin)/admin/shop/orders'))}{/snippet}
							{#if data.shop.recentOrders.length === 0}
								<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
									<EmptyState size="sm" title={m.shop_dashboard_orders_empty()} />
								</div>
							{:else}
								<List>
									{#each data.shop.recentOrders as order (order.id)}
										<!-- The badge sits under the number, not beside it: the
										     number's last digits are what tell orders apart. -->
										<ListRow
											href={resolve('/(admin)/admin/shop/orders/[id]', { id: order.id })}
											title={order.orderNumber}
											titleClass="tabular-nums"
											meta={order.email}
										>
											{#snippet subline()}
												<StatusBadge domain="payment" status={order.financialStatus} />
											{/snippet}
											{#snippet trailing()}
												<span>{money(order.totalSatang)}</span>
											{/snippet}
										</ListRow>
									{/each}
								</List>
							{/if}
						</Card>

						<Card title={m.shop_dashboard_low_stock()} flush>
							{#if data.shop.lowStock.length === 0}
								<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
									<EmptyState size="sm" title={m.shop_dashboard_low_stock_empty()} />
								</div>
							{:else}
								<List>
									{#each data.shop.lowStock as row (row.variantId)}
										<ListRow
											href={resolve('/(admin)/admin/shop/products/[id]', { id: row.productId })}
											title={row.productTitle ?? row.variantTitle}
											meta={row.productTitle ? variantLabel(row.variantTitle) || undefined : undefined}
										>
											{#snippet trailing()}
												<span class={row.available <= 0 ? 'ink-critical' : 'ink-subdued'}>
													{row.available}
												</span>
											{/snippet}
										</ListRow>
									{/each}
								</List>
							{/if}
						</Card>
					</div>
				</Stack>
			{/if}

			<!-- ─────────────── 1. NEEDS YOU ─────────────── -->
			<Stack as="section" gap="tight">
				{@render band(m.cms_dashboard_needs_you())}
				<div class="grid gap-[var(--admin-space-section)] [&>*]:min-w-0 lg:grid-cols-3">
					<Card title={m.cms_dashboard_drafts_title()} flush>
						{#snippet action()}{@render viewAll(resolve('/(admin)/admin/articles?status=draft'))}{/snippet}
						{#if drafts.length === 0}
							<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<EmptyState
									size="sm"
									title={m.cms_dashboard_drafts_empty_title()}
									description={m.cms_dashboard_drafts_empty_body()}
								/>
							</div>
						{:else}
							<List>
								{#each drafts as d (d.id)}
									<ListRow
										href={resolve('/(admin)/admin/articles/[id]', { id: d.id })}
										title={d.title}
										meta={relativeTime(d.updatedAt)}
									/>
								{/each}
							</List>
						{/if}
					</Card>

					<Card title={m.cms_dashboard_scheduled_title()} flush>
						{#snippet titleMeta()}
							{#if stats.scheduled > 0}<Badge variant="outline">{stats.scheduled}</Badge>{/if}
						{/snippet}
						{#if scheduled.length === 0}
							<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<EmptyState
									size="sm"
									title={m.cms_dashboard_scheduled_empty_title()}
									description={m.cms_dashboard_scheduled_empty_body()}
								/>
							</div>
						{:else}
							<List>
								{#each scheduled as a (a.id)}
									<ListRow
										href={resolve('/(admin)/admin/articles/[id]', { id: a.id })}
										title={a.title}
										meta="{relativeTime(a.publishedAt)} · {a.slug}"
									/>
								{/each}
							</List>
						{/if}
					</Card>

					<!--
						Content gaps: visitors asked for these in their own words and
						got nothing. The most directly actionable list on the page.
					-->
					<Card
						title={m.cms_dashboard_gaps_title()}
						description={data.noResultTerms.length ? m.cms_dashboard_gaps_help() : undefined}
						flush
					>
						{#if data.noResultTerms.length === 0}
							<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<EmptyState
									size="sm"
									title={m.cms_dashboard_gaps_empty_title()}
									description={m.cms_dashboard_gaps_empty_body()}
								/>
							</div>
						{:else}
							<List>
								{#each data.noResultTerms as t (t.term)}
									<ListRow title={t.term}>
										{#snippet trailing()}<span class="ink-subdued">{t.hits}</span>{/snippet}
									</ListRow>
								{/each}
							</List>
						{/if}
					</Card>
				</div>
			</Stack>

			<!-- ─────────────── 2. REACH ─────────────── -->
			<Stack as="section" gap="tight">
				{@render band(m.cms_dashboard_reach())}
				<div class="grid gap-[var(--admin-space-section)] [&>*]:min-w-0 lg:grid-cols-3">
					<!-- Headline number + trend -->
					<Card class="lg:col-span-2">
						<div>
							<div class="type-help type-medium ink-subdued">{m.cms_dashboard_views_30d()}</div>
							<div class="mt-1 flex items-baseline gap-2">
								<span class="type-display">{views ? num(views.current) : '—'}</span>
								{#if viewsDelta !== null}
									<!-- Tone colours the NUMBER, never the card. -->
									<span
										class="type-body type-medium tabular-nums {deltaTone === 'good'
											? 'ink-success'
											: deltaTone === 'warn'
												? 'text-[color:var(--admin-attention-text)]'
												: 'ink-subdued'}"
									>
										{viewsDelta > 0 ? '+' : ''}{viewsDelta}%
									</span>
								{/if}
							</div>
							<div class="type-help ink-subdued mt-0.5">
								{viewsDelta !== null
									? m.cms_dashboard_views_vs_previous()
									: m.cms_dashboard_views_no_baseline()}
							</div>
						</div>
						{#if hasViews && data.dailyViews.length > 0}
							<TrendChart points={data.dailyViews} label={m.cms_dashboard_trend_label()} />
						{:else}
							<EmptyState
								size="sm"
								title={m.cms_dashboard_trend_empty_title()}
								description={m.cms_dashboard_trend_empty_body()}
							/>
						{/if}
					</Card>

					<!-- Publishing posture: only the counts a decision follows from. -->
					<div class="grid grid-cols-2 gap-[var(--admin-space-section)] lg:grid-cols-1 lg:content-start">
						<StatCard
							label={m.cms_stat_published()}
							value={stats.published}
							hint={stats.newThisWeek > 0
								? m.cms_dashboard_new_this_week({ count: stats.newThisWeek })
								: undefined}
							href={resolve('/(admin)/admin/articles')}
						/>
						<StatCard
							label={m.cms_stat_drafts()}
							value={stats.drafts}
							tone={stats.drafts > 0 ? 'warn' : 'neutral'}
							href={resolve('/(admin)/admin/articles?status=draft')}
						/>
					</div>
				</div>

				<!-- Top articles, each with its own 14-day shape. -->
				<Card title={m.cms_dashboard_top_articles()} flush>
					{#if data.topArticles.length === 0}
						<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
							<EmptyState
								size="sm"
								title={m.cms_dashboard_top_articles_empty_title()}
								description={m.cms_dashboard_top_articles_empty_body()}
							/>
						</div>
					{:else}
						<List>
							{#each data.topArticles as r, i (r.path)}
								<ListRow
									href={r.articleId
										? resolve('/(admin)/admin/articles/[id]', { id: r.articleId })
										: undefined}
									title={r.title}
									meta={r.path}
								>
									{#snippet leading()}
										<span class="type-help ink-subdued block w-6 tabular-nums">#{i + 1}</span>
									{/snippet}
									{#snippet trailing()}
										{#if r.spark.length > 0}
											<span class="hidden w-24 sm:block">
												<Sparkline points={r.spark} label={m.cms_dashboard_spark_label()} />
											</span>
										{/if}
										<span class="w-14 text-right">{num(r.total)}</span>
									{/snippet}
								</ListRow>
							{/each}
						</List>
					{/if}
				</Card>
			</Stack>

			<!-- ─────────────── 3. REFERENCE ─────────────── -->
			<Stack as="section" gap="tight">
				{@render band(m.cms_dashboard_reference())}
				<div class="grid gap-[var(--admin-space-section)] [&>*]:min-w-0 lg:grid-cols-2">
					<!--
						Coverage only when a locale is behind. A permanently
						full green bar teaches the eye to skip this region.
					-->
					{#if coverageIncomplete}
						<Card title={m.cms_dashboard_coverage_title()} description={m.cms_dashboard_coverage_help()}>
							{#each [{ code: 'EN', done: coverage.en }, { code: 'TH', done: coverage.th }] as row (row.code)}
								<div>
									<div class="type-help type-medium flex items-center justify-between">
										<span>{row.code}</span>
										<span class="ink-subdued tabular-nums">
											{row.done} / {coverage.total} ({pct(row.done, coverage.total)}%)
										</span>
									</div>
									<div class="mt-1 h-1.5 overflow-hidden rounded-full bg-muted">
										<div
											class="h-full rounded-full bg-primary"
											style="width: {pct(row.done, coverage.total)}%"
										></div>
									</div>
								</div>
							{/each}
						</Card>
					{/if}

					<!-- Most-searched terms: interesting, not actionable. Reference. -->
					<Card title={m.cms_dashboard_top_search_terms()} flush>
						{#if data.topSearchTerms.length === 0}
							<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<EmptyState
									size="sm"
									title={m.cms_dashboard_search_terms_empty_title()}
									description={m.cms_dashboard_search_terms_empty_body()}
								/>
							</div>
						{:else}
							<List>
								{#each data.topSearchTerms as t (t.term)}
									<ListRow
										href={resolve(`/(www)/${getLocale()}/blog?q=${encodeURIComponent(t.term)}`)}
										title={t.term}
									>
										{#snippet trailing()}<span class="ink-subdued">{t.hits}</span>{/snippet}
									</ListRow>
								{/each}
							</List>
						{/if}
					</Card>
				</div>

				{#if data.showActivity}
					<Card title={m.cms_dashboard_activity_title()} flush>
						{#snippet action()}{@render viewAll(resolve('/(admin)/admin/audit'))}{/snippet}
						{#if activity.length === 0}
							<div class="px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<EmptyState
									size="sm"
									title={m.cms_dashboard_activity_empty_title()}
									description={m.cms_dashboard_activity_empty_body()}
								/>
							</div>
						{:else}
							<List>
								{#each activity as row (row.id)}
									<ListRow
										title={row.actorName ?? row.actorEmail ?? m.cms_dashboard_unknown_actor()}
										meta={entityLabel(row)}
									>
										{#snippet trailing()}
											<Badge variant={actionVariant(row.action)} title={row.action}>{auditVerbLabel(row.action)}</Badge>
											<span class="type-help ink-subdued">{relativeTime(row.createdAt)}</span>
										{/snippet}
									</ListRow>
								{/each}
							</List>
						{/if}
					</Card>
				{/if}
			</Stack>
		</Stack>
	{/if}
</Page>
