<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		IndexTable,
		ActionMenu,
		Banner,
		StatusBadge,
		EmptyState,
		type Column,
		type IndexView,
		type MenuAction
	} from '$lib/components/admin';
	import { ExternalLink, Pencil } from '@lucide/svelte';
	import type { PageRecord } from '$lib/server/content/types';

	let {
		data,
		form,
	}: {
		data: {
			pages: PageRecord[];
			counts: { all: number; draft: number; published: number };
			total: number;
			page: number;
			pageSize: number;
		};
		form:
			| {
					ok?: boolean;
					seeded?: Array<{ id: string; slug: string }>;
					skipped?: Array<{ slug: string; reason: string }>;
					error?: string;
			  }
			| null;
	} = $props();

	const titleOf = (p: PageRecord) => localizedTitle(p.localizations, getLocale(), p.slug);

	const views = $derived<IndexView[]>([
		{ label: m.admin_view_all(), value: '', count: data.counts.all },
		{ label: m.status_draft(), value: 'draft', count: data.counts.draft },
		{ label: m.status_published(), value: 'published', count: data.counts.published }
	]);

	const TEMPLATE_LABELS: Record<PageRecord['template'], () => string> = {
		default: m.admin_page_template_default,
		landing: m.admin_page_template_landing,
		legal: m.admin_page_template_legal
	};

	function rowActions(p: PageRecord): MenuAction[] {
		return [
			{ label: m.cms_edit(), href: resolve('/(admin)/admin/pages/[id]', { id: p.id }), icon: Pencil },
			...(p.status === 'published'
				? [
						{
							label: m.admin_view_on_site(),
							href: resolve('/(www)/[locale]/[...slug]', { locale: 'en', slug: p.slug }),
							icon: ExternalLink,
							external: true
						}
					]
				: [])
		];
	}

	const columns: Column<PageRecord>[] = [
		{ key: 'title', header: m.cms_pages_col_title(), cell: titleCell },
		{ key: 'status', header: m.col_status(), cell: statusCell },
		{ key: 'template', header: m.cms_pages_col_template(), cell: templateCell },
		{ key: 'actions', header: m.col_actions(), align: 'right', cell: actionsCell, mobile: 'end' }
	];
</script>

{#snippet titleCell(p: PageRecord)}
	<span class="block">{titleOf(p)}</span>
	<span class="block font-mono text-xs font-normal text-muted-foreground">/{p.slug}</span>
{/snippet}

{#snippet statusCell(p: PageRecord)}
	<StatusBadge domain="content" status={p.status} />
{/snippet}

{#snippet templateCell(p: PageRecord)}
	<span class="text-muted-foreground">{TEMPLATE_LABELS[p.template]?.() ?? p.template}</span>
{/snippet}

{#snippet actionsCell(p: PageRecord)}
	<ActionMenu
		items={rowActions(p)}
		label={m.admin_row_actions({ name: titleOf(p) })}
		iconOnly
		variant="ghost"
		size="sm"
	/>
{/snippet}

<svelte:head>
	<title>{m.cms_pages()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="wide"
	title={m.cms_pages()}
	description={m.cms_pages_help()}
	primaryAction={{ label: m.cms_pages_new(), href: resolve('/(admin)/admin/pages/new') }}
>
	{#if form?.ok && form.seeded && form.seeded.length > 0}
		<Banner tone="success" class="mb-4">
			<p class="font-medium">{m.cms_pages_seeded({ n: form.seeded.length.toString() })}</p>
			<ul class="mt-1 list-inside list-disc">
				{#each form.seeded as s (s.id)}
					<li>
						<a href={resolve('/(admin)/admin/pages/[id]', { id: s.id })} class="underline hover:no-underline"
							>/{s.slug}</a
						>
					</li>
				{/each}
			</ul>
		</Banner>
	{/if}

	<IndexTable
		caption={m.cms_pages()}
		{columns}
		rows={data.pages}
		getKey={(p) => p.id}
		rowHref={(p) => resolve('/(admin)/admin/pages/[id]', { id: p.id })}
		{views}
		searchPlaceholder={m.cms_search_pages()}
		page={data.page}
		pageSize={data.pageSize}
		total={data.total}
	>
		{#snippet empty()}
			<EmptyState class="border-0" title={m.cms_pages()} description={m.cms_pages_empty()}>
				{#snippet action()}
					<Button href={resolve('/(admin)/admin/pages/new')}>{m.cms_pages_new()}</Button>
				{/snippet}
				{#snippet secondaryAction()}
					<form method="POST" action="?/seedLegal" use:enhance>
						<Button
							type="submit"
							variant="outline"
							class="h-auto min-h-11 max-w-full whitespace-normal py-2 text-left sm:min-h-9"
							>{m.cms_pages_seed_legal()}</Button
						>
					</form>
				{/snippet}
			</EmptyState>
		{/snippet}
	</IndexTable>
</Page>
