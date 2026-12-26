<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import { formatDate, formatDateTime } from '$lib/i18n/format';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		IndexTable,
		ActionMenu,
		StatusBadge,
		EmptyState,
		confirmAction,
		toast,
		type Column,
		type IndexView,
		type MenuAction,
		type SortDirection
	} from '$lib/components/admin';
	import { BarChart3, ExternalLink, Pencil, Trash2 } from '@lucide/svelte';
	import type { ArticleRecord } from '$lib/server/content/types';
	import { displayStatus } from './article-status';

	type Data = {
		articles: { items: ArticleRecord[] };
		page: number;
		total: number;
		pageSize: number;
		counts: Record<'all' | ArticleRecord['status'], number | undefined>;
		sort: string | null;
		dir: SortDirection;
	};
	let { data }: { data: Data } = $props();

	function onSort(key: string, dir: SortDirection) {
		const url = new URL(page.url);
		url.searchParams.set('sort', key);
		url.searchParams.set('dir', dir);
		// Current route + new query params — no route ID exists to
		// resolve() (same case as TableToolbar's navigateWith).
		// eslint-disable-next-line svelte/no-navigation-without-resolve
		goto(url, { noScroll: true });
	}

	// Tabs replace the native "Status:" select: the counts are visible up
	// front and each view is a linkable URL.
	const views = $derived<IndexView[]>([
		{ label: m.admin_view_all(), value: '', count: data.counts.all },
		{ label: m.status_draft(), value: 'draft', count: data.counts.draft },
		{ label: m.status_published(), value: 'published', count: data.counts.published },
		{ label: m.status_archived(), value: 'archived', count: data.counts.archived }
	]);

	const titleOf = (a: ArticleRecord) => localizedTitle(a.localizations, getLocale(), a.slug);

	// One hidden delete form per row, outside the table: the table renders
	// twice (desktop table, phone list), and a form id must be unique.
	let deleteForms: Record<string, HTMLFormElement | null> = $state({});

	async function deleteArticle(article: ArticleRecord) {
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: titleOf(article) }),
			body: m.cms_delete_confirm(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) deleteForms[article.id]?.requestSubmit();
	}

	function rowActions(article: ArticleRecord): MenuAction[] {
		return [
			{
				label: m.cms_edit(),
				href: resolve('/(admin)/admin/articles/[id]', { id: article.id }),
				icon: Pencil
			},
			...(article.status === 'published'
				? [
						{
							label: m.admin_view_on_site(),
							href: resolve('/(www)/[locale]/blog/[slug]', { locale: 'en', slug: article.slug }),
							icon: ExternalLink,
							external: true
						}
					]
				: []),
			{
				label: m.shop_admin_analytics(),
				href: resolve('/(admin)/admin/articles/[id]/analytics', { id: article.id }),
				icon: BarChart3
			},
			{ label: m.cms_delete(), onSelect: () => deleteArticle(article), icon: Trash2, tone: 'critical' }
		];
	}

	const columns: Column<ArticleRecord>[] = [
		{ key: 'title', header: m.col_title(), sortable: true, cell: titleCell },
		{ key: 'status', header: m.col_status(), sortable: true, cell: statusCell },
		{ key: 'languages', header: m.col_languages(), cell: languagesCell },
		{ key: 'updated', header: m.col_updated(), sortable: true, cell: updatedCell },
		{
			key: 'actions',
			header: m.col_actions(),
			align: 'right',
			cell: actionsCell,
			mobile: 'end'
		}
	];
</script>

{#snippet titleCell(article: ArticleRecord)}
	<span class="block">{titleOf(article)}</span>
	<span class="block text-xs font-normal text-muted-foreground">{article.slug}</span>
{/snippet}

{#snippet statusCell(article: ArticleRecord)}
	{@const shown = displayStatus(article)}
	<StatusBadge domain="content" status={shown} />
	{#if shown === 'scheduled' && article.publishedAt}
		<span class="type-help ink-subdued block">{formatDateTime(article.publishedAt, getLocale())}</span>
	{/if}
{/snippet}

{#snippet languagesCell(article: ArticleRecord)}
	<span class="text-muted-foreground">
		{Object.keys(article.localizations).join(', ').toUpperCase()}
	</span>
{/snippet}

{#snippet updatedCell(article: ArticleRecord)}
	<span class="text-muted-foreground">{formatDate(article.updatedAt, getLocale())}</span>
{/snippet}

{#snippet actionsCell(article: ArticleRecord)}
	<ActionMenu
		items={rowActions(article)}
		label={m.admin_row_actions({ name: titleOf(article) })}
		iconOnly
		variant="ghost"
		size="sm"
	/>
{/snippet}

<svelte:head>
	<title>{m.cms_articles()} — {adminBrand()}</title>
</svelte:head>

{#each data.articles.items as article (article.id)}
	<form
		bind:this={deleteForms[article.id]}
		method="POST"
		action="?/delete"
		class="hidden"
		use:enhance={() =>
			async ({ result, update }) => {
				await update();
				if (result.type === 'success' || result.type === 'redirect') {
					toast.success(m.admin_toast_deleted({ name: titleOf(article) }));
				}
			}}
	>
		<input type="hidden" name="id" value={article.id} />
	</form>
{/each}

<Page
	width="wide"
	title={m.cms_articles()}
	primaryAction={{ label: m.cms_new_article(), href: resolve('/(admin)/admin/articles/new') }}
>
	<IndexTable
		caption={m.cms_articles()}
		{columns}
		rows={data.articles.items}
		getKey={(a) => a.id}
		rowHref={(a) => resolve('/(admin)/admin/articles/[id]', { id: a.id })}
		{views}
		searchPlaceholder={m.cms_search_articles()}
		sortKey={data.sort ?? undefined}
		sortDir={data.dir}
		{onSort}
		page={data.page}
		pageSize={data.pageSize}
		total={data.total}
	>
		{#snippet empty()}
			<EmptyState
				class="border-0"
				title={m.cms_no_articles()}
				description={m.admin_articles_empty_body()}
			>
				{#snippet action()}
					<Button href={resolve('/(admin)/admin/articles/new')}>{m.cms_new_article()}</Button>
				{/snippet}
			</EmptyState>
		{/snippet}
	</IndexTable>
</Page>
