<script lang="ts">
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Package, Plus, FolderPlus, Archive, Trash2, Pencil, ExternalLink, RotateCcw, Download } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		IndexTable,
		StatusBadge,
		EmptyState,
		ActionMenu,
		ResourcePicker,
		Thumbnail,
		toast,
		submitAction,
		confirmAction,
		type Column,
		type Filter,
		type IndexView,
		type MenuAction
	} from '$lib/components/admin';
	import { statusLabel } from '$lib/components/admin/status-map';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatMoney, formatNumber } from '$lib/i18n/format';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	type Product = PageData['products'][number];

	const locale = getLocale();

	// Archive/delete are admin-only server-side; editors never see an
	// action that would 403.
	const isAdmin = $derived(
		page.data.user?.role === 'admin' || page.data.user?.role === 'super_admin'
	);

	const views = $derived<IndexView[]>([
		{ label: m.cms_filter_all(), value: '', count: data.counts.all },
		{ label: m.shop_admin_status_active(), value: 'active', count: data.counts.active },
		{ label: m.status_draft(), value: 'draft', count: data.counts.draft },
		{ label: m.status_archived(), value: 'archived', count: data.counts.archived }
	]);

	const manualCollections = $derived(data.collections.filter((c) => c.kind === 'manual'));
	const collectionTitle = $derived(new Map(data.collections.map((c) => [c.id, c.title])));

	const filters = $derived<Filter[]>([
		{
			// Same parameter as the tabs, so the chip and the tab agree.
			param: 'status',
			label: m.cms_filter_status(),
			options: ['active', 'draft', 'archived'].map((v) => ({
				value: v,
				label: statusLabel('product', v)
			}))
		},
		{
			param: 'collection',
			label: m.shop_admin_collections(),
			options: data.collections.map((c) => ({ value: c.id, label: c.title }))
		},
		{
			param: 'stock',
			label: m.shop_prod_filter_stock(),
			options: [
				{ value: 'in', label: m.shop_admin_in_stock() },
				{ value: 'low', label: m.shop_prod_stock_low_filter() },
				{ value: 'out', label: m.shop_prod_stock_out() }
			]
		},
		{
			param: 'lang',
			label: m.shop_prod_filter_language(),
			options: [{ value: 'missing_th', label: m.shop_prod_missing_thai() }]
		},
		{
			param: 'vendor',
			label: m.shop_admin_vendor(),
			pinned: false,
			options: data.vendors.map((v) => ({ value: v, label: v }))
		},
		{
			param: 'type',
			label: m.shop_admin_product_type(),
			pinned: false,
			options: data.productTypes.map((v) => ({ value: v, label: v }))
		}
	]);

	let selected = $state<string[]>([]);
	// A row hidden by a filter change must not stay selected: it would
	// silently receive the bulk action.
	$effect(() => {
		const visible = new Set(data.products.map((p) => p.id));
		const kept = selected.filter((id) => visible.has(id));
		if (kept.length !== selected.length) selected = kept;
	});

	const editHref = (p: Product) => resolve('/(admin)/admin/shop/products/[id]', { id: p.id });
	const storefrontHref = (p: Product) => `/${locale}/products/${p.slug}`;
	const imageSrc = (p: Product) => (p.imageMediaId ? `/api/media/${p.imageMediaId}` : null);

	function inventoryText(p: Product): string {
		if (!p.tracked) return m.shop_prod_inventory_untracked();
		const qty = formatNumber(p.available, locale);
		return p.variantCount > 1
			? m.shop_prod_inventory_for_variants({ count: qty, variants: String(p.variantCount) })
			: m.shop_prod_inventory_in_stock({ count: qty });
	}
	function inventoryTone(p: Product): string {
		if (!p.tracked) return 'text-muted-foreground';
		if (!p.inStock) return 'text-[color:var(--admin-critical-text)]';
		if (p.lowVariants > 0) return 'text-[color:var(--admin-attention-text)]';
		return '';
	}

	// ── Actions ─────────────────────────────────────────────────────
	/**
	 * Archive is reversible, so it acts at once and offers Undo in the
	 * toast (restores each product's previous status through ?/bulk)
	 * instead of asking first.
	 */
	async function archive(products: Product[]) {
		const live = products.filter((p) => p.status !== 'archived');
		if (live.length === 0) return;
		try {
			await submitAction('?/bulk', { ids: live.map((p) => p.id), op: 'archive' });
		} catch {
			toast.error(m.admin_toast_error());
			return;
		}
		selected = [];
		const message =
			live.length === 1
				? m.shop_admin_archived_toast({ title: live[0].title })
				: m.shop_prod_archived_many({ count: String(live.length) });
		toast.undoable(message, async () => {
			const active = live.filter((p) => p.status === 'active').map((p) => p.id);
			const draft = live.filter((p) => p.status === 'draft').map((p) => p.id);
			if (active.length) await submitAction('?/bulk', { ids: active, op: 'activate' });
			if (draft.length) await submitAction('?/bulk', { ids: draft, op: 'draft' });
		});
	}

	async function unarchive(p: Product) {
		try {
			await submitAction('?/bulk', { ids: [p.id], op: 'draft' });
			toast.success(m.shop_prod_unarchived({ title: p.title }));
		} catch {
			toast.error(m.admin_toast_error());
		}
	}

	async function setStatus(op: 'activate' | 'draft') {
		const ids = [...selected];
		try {
			await submitAction('?/bulk', { ids, op });
			selected = [];
			toast.success(m.shop_prod_status_updated({ count: String(ids.length) }));
		} catch {
			toast.error(m.admin_toast_error());
		}
	}

	async function remove(products: Product[]) {
		const count = products.length;
		const ok = await confirmAction({
			title:
				count === 1
					? m.shop_admin_delete_confirm({ title: products[0].title })
					: m.shop_prod_delete_many_title({ count: String(count) }),
			body: m.shop_admin_delete_product_help(),
			confirmLabel: m.shop_admin_delete(),
			tone: 'critical'
		});
		if (!ok) return;
		try {
			// The server re-checks confirmCount against the id list.
			await submitAction('?/bulk', {
				ids: products.map((p) => p.id),
				op: 'delete',
				confirmCount: String(count)
			});
			selected = [];
			toast.success(m.shop_prod_deleted({ count: String(count) }));
		} catch {
			toast.error(m.admin_toast_error());
		}
	}

	let collectionPickerOpen = $state(false);
	async function addToCollection(ids: string[]) {
		const collectionId = ids[0];
		if (!collectionId) return;
		const productIds = [...selected];
		try {
			await submitAction('?/bulk', { ids: productIds, op: 'add_to_collection', collectionId });
			selected = [];
			toast.success(
				m.shop_prod_added_to_collection({
					count: String(productIds.length),
					collection: collectionTitle.get(collectionId) ?? ''
				})
			);
		} catch {
			toast.error(m.admin_toast_error());
		}
	}

	const selectedRows = $derived(data.products.filter((p) => selected.includes(p.id)));

	const bulkMore = $derived<MenuAction[]>(
		isAdmin
			? [
					{ label: m.admin_bulk_archive(), icon: Archive, onSelect: () => archive(selectedRows) },
					{ label: m.admin_bulk_delete(), icon: Trash2, tone: 'critical', onSelect: () => remove(selectedRows) }
				]
			: []
	);

	/** One menu per row replaces the archive and red trash icons. */
	function rowActions(p: Product): MenuAction[] {
		const items: MenuAction[] = [{ label: m.shop_prod_edit(), icon: Pencil, href: editHref(p) }];
		if (p.status === 'active') {
			items.push({ label: m.shop_prod_view_storefront(), icon: ExternalLink, href: storefrontHref(p), external: true });
		}
		if (isAdmin) {
			items.push(
				p.status === 'archived'
					? { label: m.shop_prod_unarchive(), icon: RotateCcw, onSelect: () => unarchive(p) }
					: { label: m.shop_admin_archive(), icon: Archive, onSelect: () => archive([p]) },
				{ label: m.shop_admin_delete(), icon: Trash2, tone: 'critical', onSelect: () => remove([p]) }
			);
		}
		return items;
	}

	const columns: Column<Product>[] = [
		{ key: 'title', header: m.shop_admin_col_title(), sortable: true, cell: titleCell },
		{ key: 'status', header: m.cms_filter_status(), sortable: true, cell: statusCell },
		{ key: 'inventory', header: m.shop_prod_col_inventory(), sortable: true, cell: inventoryCell },
		{ key: 'price', header: m.shop_admin_price_from(), align: 'right', numeric: true, sortable: true, cell: priceCell },
		// From 1440 up: at 1280 the wide page's 976px column has no room for it
		// and the table ran 15px past the window (layout audit).
		{ key: 'type', header: m.shop_admin_product_type(), cell: typeCell, class: 'hidden min-[90rem]:table-cell' },
		{ key: 'languages', header: m.shop_prod_col_languages(), cell: languagesCell, class: 'hidden lg:table-cell' },
		{ key: 'actions', header: m.shop_prod_col_actions(), align: 'right', cell: actionsCell, mobile: 'hidden' }
	];
</script>

{#snippet thumb(p: Product)}
	<Thumbnail src={imageSrc(p)} />
{/snippet}

{#snippet titleCell(p: Product)}
	<span class="block max-w-[22rem] truncate">{p.title}</span>
	{#if p.vendor || p.variantCount > 1}
		<span class="block max-w-[22rem] truncate text-xs font-normal text-muted-foreground">
			{[p.vendor, p.variantCount > 1 ? m.shop_prod_variant_count({ count: String(p.variantCount) }) : null]
				.filter(Boolean)
				.join(' · ')}
		</span>
	{/if}
{/snippet}

{#snippet statusCell(p: Product)}
	<StatusBadge domain="product" status={p.status} />
{/snippet}

{#snippet inventoryCell(p: Product)}
	<span class="whitespace-nowrap {inventoryTone(p)}">{inventoryText(p)}</span>
{/snippet}

{#snippet priceCell(p: Product)}
	<span class="whitespace-nowrap">{p.priceFromSatang === null ? '—' : formatMoney(p.priceFromSatang, locale)}</span>
{/snippet}

{#snippet typeCell(p: Product)}
	<span class="whitespace-nowrap text-muted-foreground">{p.productType ?? '—'}</span>
{/snippet}

{#snippet languagesCell(p: Product)}
	<span class="inline-flex items-center gap-1.5 text-xs">
		<span class="rounded border border-border px-1.5 py-0.5">EN</span>
		{#if p.hasThai}
			<span class="rounded border border-border px-1.5 py-0.5">TH</span>
		{:else}
			<span
				class="rounded border border-dashed border-[color:var(--admin-attention-text)] px-1.5 py-0.5 text-[color:var(--admin-attention-text)]"
				title={m.shop_prod_missing_thai()}
			>
				TH<span class="sr-only"> ({m.shop_prod_missing_thai()})</span>
			</span>
		{/if}
	</span>
{/snippet}

{#snippet actionsCell(p: Product)}
	<ActionMenu
		items={rowActions(p)}
		label={m.admin_row_actions({ name: p.title })}
		iconOnly
		variant="ghost"
		size="sm"
	/>
{/snippet}

{#snippet mobileCard(p: Product)}
	<!-- Phone card (benchmark §4.4): title, then stock · price, then the badge. -->
	<span class="block truncate text-sm font-semibold">{p.title}</span>
	<span class="mt-0.5 block truncate text-[13px] text-muted-foreground">
		<span class={inventoryTone(p)}>{inventoryText(p)}</span>
		{#if p.priceFromSatang !== null}· {formatMoney(p.priceFromSatang, locale)}{/if}
	</span>
	<span class="mt-1.5 flex flex-wrap items-center gap-1.5">
		<StatusBadge domain="product" status={p.status} />
		{#if !p.hasThai}
			<span class="text-xs text-[color:var(--admin-attention-text)]">{m.shop_prod_missing_thai()}</span>
		{/if}
	</span>
{/snippet}

{#snippet emptyAction()}
	<Button href={resolve('/(admin)/admin/shop/products/new')}>
		<Plus aria-hidden="true" />
		{m.shop_admin_create_first_product()}
	</Button>
{/snippet}

<svelte:head>
	<title>{m.shop_admin_products()} — {adminBrand()}</title>
</svelte:head>

<Page
	title={m.shop_admin_products()}
	width="wide"
	primaryAction={{ label: m.shop_admin_new_product(), icon: Plus, href: resolve('/(admin)/admin/shop/products/new') }}
	secondaryActions={data.tonbabImport
		? [{ label: m.psync_import_button(), icon: Download, href: resolve('/(admin)/admin/shop/products/import') }]
		: []}
>
	<IndexTable
		caption={m.shop_admin_products()}
		{columns}
		rows={data.products}
		getKey={(p) => p.id}
		rowHref={editHref}
		rowLabel={(p) => p.title}
		thumbnail={thumb}
		mobileRow={mobileCard}
		{views}
		viewParam="status"
		savedViews={data.savedViews}
		savedViewResource="products"
		searchPlaceholder={m.shop_prod_search()}
		{filters}
		sortKey={data.sort ?? undefined}
		sortDir={data.dir}
		selectable
		{selected}
		onSelectionChange={(keys) => (selected = keys)}
		page={data.page}
		pageSize={data.pageSize}
		total={data.total}
	>
		{#snippet bulkActions()}
			<Button variant="outline" size="sm" onclick={() => setStatus('activate')}>{m.admin_bulk_set_active()}</Button>
			<Button variant="outline" size="sm" onclick={() => setStatus('draft')}>{m.admin_bulk_set_draft()}</Button>
			{#if manualCollections.length > 0}
				<Button variant="outline" size="sm" onclick={() => (collectionPickerOpen = true)}>
					<FolderPlus aria-hidden="true" />
					{m.shop_prod_add_to_collection()}
				</Button>
			{/if}
			{#if bulkMore.length > 0}
				<ActionMenu items={bulkMore} label={m.admin_more_actions()} iconOnly size="sm" />
			{/if}
		{/snippet}
		{#snippet empty()}
			<EmptyState icon={Package} title={m.shop_admin_no_products()} action={emptyAction} />
		{/snippet}
	</IndexTable>
</Page>

<ResourcePicker
	bind:open={collectionPickerOpen}
	title={m.shop_prod_add_to_collection()}
	items={manualCollections.map((c) => ({ id: c.id, title: c.title }))}
	multiple={false}
	confirmLabel={m.shop_prod_add()}
	onConfirm={(ids) => addToCollection(ids)}
/>
