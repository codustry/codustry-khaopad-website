<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Button } from '$lib/components/ui';
	import { type StatusTone } from '$lib/components/admin';
	import { Badge, Card, EmptyState, List, Page, Stack, Banner } from '$lib/components/admin/kit';
	import { formatDateTime } from '$lib/i18n/format';
	import type { ReviewStatus } from '$plugins/reviews/schema';
	import type { PageData } from './$types';

	let { data, form }: { data: PageData; form: { ok?: boolean; error?: string } | null } =
		$props();

	const tabs: Array<{ key: ReviewStatus; label: () => string }> = [
		{ key: 'pending', label: m.admin_reviews_status_pending },
		{ key: 'approved', label: m.admin_reviews_status_approved },
		{ key: 'rejected', label: m.admin_reviews_status_rejected }
	];

	const statusLabel = (status: string): string =>
		tabs.find((t) => t.key === status)?.label() ?? status;

	function toneFor(status: string): StatusTone {
		if (status === 'approved') return 'success';
		if (status === 'rejected') return 'danger';
		return 'warning';
	}

	const locale = getLocale();
</script>

<svelte:head>
	<title>{m.admin_reviews_title()} — {adminBrand()}</title>
</svelte:head>

<!--
	One stacked row per review at every width: the review text needs the
	room, and approve / reject sit under it where a thumb reaches them,
	instead of past the edge of a sideways-scrolling table on a phone.
-->
<Page width="wide" title={m.admin_reviews_title()} description={m.admin_reviews_help()}>
	{#snippet titleMeta()}
		{#if data.pendingCount > 0}
			<Badge
				status="pending"
				tone="attention"
				label={m.admin_reviews_pending_count({ count: String(data.pendingCount) })}
			/>
		{/if}
	{/snippet}

	<Stack gap="section">
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{/if}

		<Card flush>
			<nav class="flex gap-1 overflow-x-auto border-b border-border px-2" aria-label={m.admin_reviews_title()}>
				{#each tabs as t (t.key)}
					<a
						href={resolve(`/(admin)/admin/reviews?status=${t.key}`)}
						aria-current={data.status === t.key ? 'page' : undefined}
						class="type-body -mb-px inline-flex min-h-11 shrink-0 items-center border-b-2 px-3 md:min-h-10 {data.status ===
						t.key
							? 'border-primary font-medium text-foreground'
							: 'border-transparent text-muted-foreground hover:text-foreground'}"
					>
						{t.label()}
					</a>
				{/each}
			</nav>

			{#if data.items.length === 0}
				<EmptyState size="sm" title={m.admin_reviews_empty({ status: statusLabel(data.status) })} />
			{:else}
				<List label={m.admin_reviews_caption({ status: statusLabel(data.status) })}>
					{#each data.items as r (r.id)}
						{@const product = data.productById[r.productId]}
						<li class="space-y-2 px-[var(--admin-space-card)] py-3">
							<div class="flex flex-wrap items-center gap-2">
								<span
									class="type-body text-amber-500"
									aria-label={m.shop_reviews_stars_aria({ rating: String(r.rating) })}
								>
									{'★'.repeat(r.rating)}{'☆'.repeat(5 - r.rating)}
								</span>
								<Badge status={r.status} tone={toneFor(r.status)} label={statusLabel(r.status)} />
								{#if r.verified === 1}
									<Badge status="verified" tone="success" label={m.shop_reviews_verified()} />
								{/if}
							</div>
							{#if r.title}
								<p class="type-label break-words">{r.title}</p>
							{/if}
							<p class="type-body line-clamp-4 whitespace-pre-wrap break-words text-muted-foreground">
								{r.body}
							</p>
							<p class="type-help ink-subdued flex flex-wrap gap-x-3 gap-y-1">
								{#if product}
									<a
										href={resolve('/(admin)/admin/shop/products/[id]', { id: r.productId })}
										class="-my-3 inline-flex min-h-11 items-center underline-offset-2 hover:text-foreground hover:underline md:my-0 md:min-h-0"
									>
										{product.title}
									</a>
								{:else}
									<span>{r.productId}</span>
								{/if}
								<span class="break-all">{r.email}</span>
								<span class="tabular-nums">{formatDateTime(r.createdAt, locale)}</span>
							</p>
							<div class="flex flex-wrap gap-2 pt-1">
									{#if r.status !== 'approved'}
										<form method="POST" action="?/setStatus" use:enhance>
											<input type="hidden" name="id" value={r.id} />
											<input type="hidden" name="status" value="approved" />
											<Button type="submit" size="sm">{m.admin_reviews_approve()}</Button>
										</form>
									{/if}
									{#if r.status !== 'rejected'}
										<form method="POST" action="?/setStatus" use:enhance>
											<input type="hidden" name="id" value={r.id} />
											<input type="hidden" name="status" value="rejected" />
											<Button type="submit" variant="outline" size="sm" class="text-destructive">
												{m.admin_reviews_reject()}
											</Button>
										</form>
									{/if}
							</div>
						</li>
					{/each}
				</List>
			{/if}
		</Card>

		{#if data.hasPrev || data.hasNext}
			<div class="flex items-center justify-between">
				{#if data.hasPrev}
					<Button
						href={resolve(`/(admin)/admin/reviews?status=${data.status}&page=${data.page - 1}`)}
						variant="outline"
					>
						{m.cms_audit_prev()}
					</Button>
				{:else}
					<span></span>
				{/if}
				{#if data.hasNext}
					<Button
						href={resolve(`/(admin)/admin/reviews?status=${data.status}&page=${data.page + 1}`)}
						variant="outline"
					>
						{m.cms_audit_next()}
					</Button>
				{/if}
			</div>
		{/if}
	</Stack>
</Page>
