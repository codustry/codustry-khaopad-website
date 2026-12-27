<script lang="ts" module>
	/** Per-variant data the product graph does not carry (admin only). */
	export type VariantExtra = {
		costSatang: number | null;
		continueSelling: boolean;
		/** False once an order, cart or bundle points at the variant. */
		deletable: boolean;
		orders: number;
	};

	/** What the `seo` slot gets: the live titles/descriptions it falls back to. */
	export type SeoSlotContext = {
		titleEn: string;
		descEn: string;
		titleTh: string;
		descTh: string;
		saving: boolean;
	};

	export type ProductFormState = {
		error?: string;
		field?: string;
		/** Stock rows already applied before a save failed (cleared here). */
		applied?: string[];
		success?: boolean;
	} | null;
</script>

<script lang="ts">
	/**
	 * The product editor, for both a new product and an existing one
	 * (benchmark §4.5): one form, one SaveBar, one header Save.
	 *
	 * - Main column: title and description per locale (EN | TH tabs with a
	 *   "missing Thai" dot), media, pricing / inventory for a single-variant
	 *   product or the variants grid, bundle contents, and a slot for the
	 *   search-engine listing.
	 * - Side column: Status first (it moves above everything on phones),
	 *   then Organisation (vendor, type, collections, tags).
	 * - A new product takes its options here, and every combination gets a
	 *   row with price, compare-at, SKU, barcode, image and opening stock,
	 *   so one submit creates the whole product.
	 * - Stock on an existing product is staged through an "Adjust stock"
	 *   popover per variant and applied on save, one ledger adjustment per
	 *   changed row (see the save action).
	 * - Media is an ordered gallery (0057): add several images from the
	 *   library at once, reorder by drag or with the move buttons (keyboard
	 *   and touch), and the first image is the featured one.
	 * - Variant structure on an existing product (add an option or value,
	 *   add / archive / restore / delete a variant) is applied at once
	 *   through its own action, only while the form has no unsaved edits,
	 *   and the form re-seeds from the reloaded product afterwards.
	 */
	import { deserialize, enhance } from '$app/forms';
	import { invalidateAll } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { tick, type Snippet } from 'svelte';
	import {
		Archive,
		ArchiveRestore,
		ArrowLeft,
		ArrowRight,
		BarChart3,
		ExternalLink,
		GripVertical,
		ImagePlus,
		Plus,
		Trash2,
		X,
		Pencil
	} from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { variantLabel } from '$lib/shop/variant-label';
	import { getLocale } from '$lib/paraglide/runtime';
	import { Button, Input } from '$lib/components/ui';
	import * as Popover from '$lib/components/ui/popover';
	import { Combobox } from '$lib/components/ui/combobox';
	import {
		Page,
		Card,
		Banner,
		ResourceLayout,
		LocaleTabs,
		SaveBar,
		Select,
		StatusBadge,
		ChipInput,
		ResourcePicker,
		Thumbnail,
		DirtyState,
		guardUnsavedChanges,
		toast,
		confirmAction,
		ActionMenu,
		type MenuAction
	} from '$lib/components/admin';
	import MarkdownEditor from '$lib/components/editor/MarkdownEditor.svelte';
	import MediaPicker from '$lib/components/editor/MediaPicker.svelte';
	import { formatNumber } from '$lib/i18n/format';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import { moveItem, MAX_PRODUCT_MEDIA, type GalleryImage } from '$lib/shop/gallery';
	import { fromGrams, marginOf, type WeightUnit } from '$lib/shop/pricing';
	import { formatSatang, parseBahtToSatang, type Satang } from '$plugins/shop/money';
	import {
		DEFAULT_VARIANT_KEY,
		MAX_OPTIONS,
		comboKey,
		comboTitle,
		parseOptionValues,
		usableOptions,
		variantCombinations
	} from '$lib/shop/variant-matrix';
	import type { ShopProductWithGraph } from '$plugins/shop/service';

	type Collection = { id: string; title: string; kind: 'manual' | 'smart' };
	type BundleCandidate = {
		variantId: string;
		variantTitle: string;
		sku: string | null;
		productTitle: string;
		available: number | null;
	};
	type Variant = ShopProductWithGraph['variants'][number];

	let {
		mode,
		product = null,
		collections,
		collectionIds = [],
		vendors = [],
		productTypes = [],
		bundleCandidates = [],
		stockOwner = null,
		sync = null,
		formState = null,
		gallery = [],
		variantExtras = {},
		extraSnapshot,
		onDiscard,
		seo,
		syncCard
	}: {
		mode: 'new' | 'edit';
		product?: ShopProductWithGraph | null;
		collections: Collection[];
		collectionIds?: string[];
		vendors?: string[];
		productTypes?: string[];
		bundleCandidates?: BundleCandidate[];
		stockOwner?: string | null;
		/**
		 * Product sync: fields Tonbab owns for this product and the variants
		 * it feeds. Those inputs are read-only; the server keeps their
		 * stored values whatever is posted.
		 */
		sync?: { lockedFields: string[]; linkedVariantIds: string[] } | null;
		formState?: ProductFormState;
		/** The product's gallery in order (first = featured). */
		gallery?: GalleryImage[];
		/** Cost, overselling and deletability per existing variant id. */
		variantExtras?: Record<string, VariantExtra>;
		/**
		 * State the page keeps for the `seo` slot, serialised, so the
		 * unsaved-changes guard and SaveBar include it.
		 */
		extraSnapshot?: () => string;
		/** Called on Discard (and after a structure change) to reset slot state. */
		onDiscard?: () => void;
		/**
		 * Search engine listing card (per-locale SEO title/description and
		 * a SERP preview). Rendered after the variants when provided.
		 */
		seo?: Snippet<[SeoSlotContext]>;
		/** Product sync status card, shown above the form (its own forms). */
		syncCard?: Snippet;
	} = $props();

	const FORM_ID = 'product-form';
	const locale = getLocale();
	const isNew = $derived(mode === 'new');
	const isAdmin = $derived(
		page.data.user?.role === 'admin' || page.data.user?.role === 'super_admin'
	);

	/** satang → "199.50" for an <input>; the server parses it back. */
	const toBaht = (amount: number) => (amount / 100).toFixed(2);

	// ── Editable state ──────────────────────────────────────────────
	// Seeded once from the loaded product (untracked on purpose: re-seeding
	// on prop changes would clobber in-progress edits). Same pattern as
	// ArticleForm.svelte.
	type RowFields = {
		price: string;
		compareAt: string;
		sku: string;
		barcode: string;
		mediaId: string;
		/** New product: opening stock. */
		stock: string;
		/** Existing product: staged adjustment ("+3", "-2"), applied on save. */
		adjust: string;
		/** Cost per item in baht ("" = not set). Admin only. */
		cost: string;
		weight: string;
		weightUnit: WeightUnit;
		continueSelling: boolean;
	};
	type OptionRow = { name: string; values: string };

	const blankRow = (): RowFields => ({
		price: '',
		compareAt: '',
		sku: '',
		barcode: '',
		mediaId: '',
		stock: '',
		adjust: '',
		cost: '',
		weight: '',
		weightUnit: 'g',
		continueSelling: false
	});

	function initialValues() {
		const p = product;
		const manual = new Set(collections.filter((c) => c.kind === 'manual').map((c) => c.id));
		return {
			titleEn: p?.localizations['en']?.title ?? '',
			descEn: p?.localizations['en']?.descriptionMarkdown ?? '',
			titleTh: p?.localizations['th']?.title ?? '',
			descTh: p?.localizations['th']?.descriptionMarkdown ?? '',
			status: (p?.status ?? 'draft') as 'draft' | 'active' | 'archived',
			vendor: p?.vendor ?? '',
			productType: p?.productType ?? '',
			tags: parseTagList(p?.tags ?? null),
			collectionIds: collectionIds.filter((id) => manual.has(id)),
			images: gallery.map((g) => ({ mediaId: g.mediaId, alt: g.alt ?? '' })),
			fields: p
				? Object.fromEntries(
						p.variants.map((v) => {
							const extra = variantExtras[v.id];
							const weight = fromGrams(v.weightGrams);
							return [
								v.id,
								{
									price: toBaht(v.priceSatang),
									compareAt: v.compareAtSatang != null ? toBaht(v.compareAtSatang) : '',
									sku: v.sku ?? '',
									barcode: v.barcode ?? '',
									mediaId: v.mediaId ?? '',
									stock: '',
									adjust: '',
									cost: extra?.costSatang != null ? toBaht(extra.costSatang) : '',
									weight: weight.value,
									weightUnit: weight.unit,
									continueSelling: extra?.continueSelling ?? false
								}
							];
						})
					)
				: { [DEFAULT_VARIANT_KEY]: blankRow() },
			options: [] as OptionRow[],
			// #165 — bundle config. Components hang off the first variant
			// (see the note in the save action).
			isBundle: p?.isBundle ?? false,
			bundleComponents: (p?.variants[0]?.bundleComponents ?? []).map((c) => ({
				variantId: c.componentVariantId,
				quantity: String(c.quantity)
			}))
		};
	}

	function parseTagList(raw: string | null): string[] {
		if (!raw) return [];
		try {
			const v = JSON.parse(raw);
			return Array.isArray(v) ? v.filter((t): t is string => typeof t === 'string') : [];
		} catch {
			return [];
		}
	}

	const seed = initialValues();
	let titleEn = $state(seed.titleEn);
	let descEn = $state(seed.descEn);
	let titleTh = $state(seed.titleTh);
	let descTh = $state(seed.descTh);
	let status = $state(seed.status);
	let vendor = $state(seed.vendor);
	let productType = $state(seed.productType);
	let tags = $state(seed.tags);
	let selectedCollections = $state(seed.collectionIds);
	let images = $state<Array<{ mediaId: string; alt: string }>>(seed.images);
	let fields = $state<Record<string, RowFields>>(seed.fields);
	let options = $state<OptionRow[]>(seed.options);
	let isBundle = $state(seed.isBundle);
	let bundleComponents = $state(seed.bundleComponents);
	let saving = $state(false);
	let activeLocale = $state('en');
	/** Bumped on discard so the comboboxes re-read their value. */
	let resetKey = $state(0);

	// ── Variant rows ────────────────────────────────────────────────
	const parsedOptions = $derived(
		options.map((o) => ({ name: o.name.trim(), values: parseOptionValues(o.values) }))
	);
	const liveOptions = $derived(usableOptions(parsedOptions));
	const combos = $derived(variantCombinations(parsedOptions));

	type Row = { key: string; prefix: string; title: string; variant: Variant | null };
	const rows = $derived<Row[]>(
		product
			? product.variants.map((v) => ({
					key: v.id,
					prefix: `variant_${v.id}`,
					title: v.titleCached || m.shop_admin_default_variant(),
					variant: v
				}))
			: combos.length
				? combos.map((c) => ({
						key: comboKey(c),
						prefix: `variant_${comboKey(c)}`,
						title: comboTitle(parsedOptions, c),
						variant: null
					}))
				: [
						{
							key: DEFAULT_VARIANT_KEY,
							prefix: `variant_${DEFAULT_VARIANT_KEY}`,
							title: m.shop_admin_default_variant(),
							variant: null
						}
					]
	);
	/** One variant and no options: Pricing + Inventory cards instead of a grid. */
	const single = $derived(
		rows.length === 1 && (product ? product.options.length === 0 : combos.length === 0)
	);

	// New rows inherit the price typed before options were added.
	$effect(() => {
		const template = fields[DEFAULT_VARIANT_KEY] ?? blankRow();
		for (const row of rows) {
			if (!fields[row.key]) {
				fields[row.key] = { ...blankRow(), price: template.price, compareAt: template.compareAt };
			}
		}
	});

	// ── Bulk edit over selected variant rows ────────────────────────
	let selectedRows = $state<string[]>([]);
	$effect(() => {
		const keys = new Set(rows.map((r) => r.key));
		const kept = selectedRows.filter((k) => keys.has(k));
		if (kept.length !== selectedRows.length) selectedRows = kept;
	});
	const allSelected = $derived(rows.length > 0 && selectedRows.length === rows.length);
	let bulkOpen = $state(false);
	let bulkPrice = $state('');
	let bulkCompare = $state('');
	let bulkStock = $state('');
	let bulkCost = $state('');
	function applyBulk() {
		for (const key of selectedRows) {
			const f = fields[key];
			if (!f) continue;
			if (bulkPrice.trim()) f.price = bulkPrice.trim();
			if (bulkCompare.trim()) f.compareAt = bulkCompare.trim() === '-' ? '' : bulkCompare.trim();
			if (bulkStock.trim()) {
				if (isNew) f.stock = bulkStock.trim();
				else f.adjust = bulkStock.trim();
			}
			if (bulkCost.trim()) f.cost = bulkCost.trim() === '-' ? '' : bulkCost.trim();
		}
		toast.info(m.shop_prod_bulk_applied({ count: String(selectedRows.length) }));
		bulkPrice = bulkCompare = bulkStock = bulkCost = '';
		bulkOpen = false;
	}

	// ── Stock (existing product) ────────────────────────────────────
	/** "5" → "-5", "-5" → "5", "" → "-" (then type the digits). */
	const flipSign = (raw: string) => {
		const t = String(raw ?? '').trim();
		if (t.startsWith('-')) return t.slice(1);
		return `-${t.replace(/^\+/, '')}`;
	};
	const adjustOf = (key: string) => {
		const n = Number(fields[key]?.adjust ?? '');
		return Number.isInteger(n) ? n : 0;
	};
	const managedElsewhere = (v: Variant | null) => Boolean(stockOwner && v?.sku);
	/** True when Tonbab owns `field` (for a variant field: on a linked variant). */
	const locked = (field: string, variantId?: string) =>
		Boolean(
			sync?.lockedFields.includes(field) &&
				(variantId === undefined || sync.linkedVariantIds.includes(variantId))
		);
	const lockedClass = 'bg-muted text-muted-foreground cursor-not-allowed';
	/** Options and variants come from Tonbab: add/remove happens there. */
	const variantsLocked = $derived(locked('variants'));

	// ── Images ──────────────────────────────────────────────────────
	let pickerOpen = $state(false);
	let pickerKey = $state<string | null>(null);
	function pickImage(key: string) {
		pickerKey = key;
		pickerOpen = true;
	}

	// ── Gallery ─────────────────────────────────────────────────────
	let galleryPickerOpen = $state(false);
	/** Polite announcement after a move, for screen readers. */
	let galleryStatus = $state('');
	let dragFrom = $state<number | null>(null);
	let dragOver = $state<number | null>(null);

	function addImages(picked: Array<{ id: string }>) {
		const have = new Set(images.map((i) => i.mediaId));
		const room = MAX_PRODUCT_MEDIA - images.length;
		const fresh = picked.filter((p) => !have.has(p.id)).slice(0, Math.max(0, room));
		images = [...images, ...fresh.map((p) => ({ mediaId: p.id, alt: '' }))];
		if (fresh.length) {
			galleryStatus = m.shop_prod_gallery_added({ count: String(fresh.length) });
		}
	}

	async function moveImage(from: number, to: number, focusDir?: 'earlier' | 'later') {
		if (to < 0 || to >= images.length || from === to) return;
		const id = images[from].mediaId;
		images = moveItem(images, from, to);
		galleryStatus = m.shop_prod_gallery_moved({
			n: String(to + 1),
			total: String(images.length)
		});
		if (!focusDir) return;
		// Keep focus on the moved image's control; at an edge the button
		// disables, so hand focus to the other direction.
		await tick();
		const atEdge = focusDir === 'earlier' ? to === 0 : to === images.length - 1;
		const dir = atEdge ? (focusDir === 'earlier' ? 'later' : 'earlier') : focusDir;
		document.getElementById(`gallery-${dir}-${id}`)?.focus();
	}

	function removeImage(index: number) {
		images = images.filter((_, i) => i !== index);
		galleryStatus = m.shop_prod_gallery_removed();
	}

	function onDrop(index: number) {
		if (dragFrom !== null) moveImage(dragFrom, index);
		dragFrom = dragOver = null;
	}

	// ── Cost / margin ───────────────────────────────────────────────
	function marginFor(key: string) {
		const f = fields[key];
		if (!f) return null;
		const price = parseBahtToSatang(f.price);
		const cost = f.cost.trim() ? parseBahtToSatang(f.cost) : null;
		return marginOf(price, cost);
	}
	const money = (amount: number) => formatSatang(amount as Satang, 'th');

	// ── Variant structure (existing product) ────────────────────────
	let structBusy = $state(false);
	const usedValueIds = $derived(
		new Set(product ? product.variants.flatMap((v) => v.optionValueIds) : [])
	);
	let newValue = $state<Record<string, string>>({});
	let newOptionName = $state('');
	let newOptionValue = $state('');
	let addVariantOpen = $state(false);
	let newVariant = $state<{ values: Record<string, string>; price: string; sku: string; stock: string }>({
		values: {},
		price: '',
		sku: '',
		stock: ''
	});

	/**
	 * Posts one structure action (`?/addVariant`, …) outside the main
	 * form, then reloads the product and re-seeds the form, which is
	 * clean at this point, so nothing typed is lost.
	 */
	async function structural(action: string, data: Record<string, string | string[]>): Promise<boolean> {
		if (dirty.dirty) {
			toast.error(m.shop_prod_structure_save_first());
			return false;
		}
		structBusy = true;
		try {
			const body = new FormData();
			for (const [k, v] of Object.entries(data)) for (const x of [v].flat()) body.append(k, x);
			const res = await fetch(`?/${action}`, {
				method: 'POST',
				body,
				headers: { 'x-sveltekit-action': 'true' }
			});
			const result = deserialize(await res.text());
			if (result.type === 'success') {
				await invalidateAll();
				discard();
				toast.success(String((result.data as { message?: string } | undefined)?.message ?? m.admin_toast_saved()));
				return true;
			}
			toast.error(
				(result.type === 'failure' && (result.data as ProductFormState)?.error) || m.admin_toast_error()
			);
			return false;
		} catch {
			toast.error(m.admin_toast_error());
			return false;
		} finally {
			structBusy = false;
		}
	}

	async function addValue(optionId: string) {
		const value = (newValue[optionId] ?? '').trim();
		if (!value) return;
		if (await structural('addOptionValue', { option_id: optionId, option_value: value })) {
			newValue[optionId] = '';
		}
	}

	async function addOptionAxis() {
		if (!newOptionName.trim() || !newOptionValue.trim()) return;
		if (await structural('addOption', { option_name: newOptionName, option_value: newOptionValue })) {
			newOptionName = newOptionValue = '';
		}
	}

	async function submitNewVariant() {
		if (!product) return;
		const ids = product.options.map((o) => newVariant.values[o.id] ?? '');
		if (ids.some((id) => !id) || !newVariant.price.trim()) {
			toast.error(m.shop_prod_add_variant_incomplete());
			return;
		}
		const ok = await structural('addVariant', {
			option_value_id: ids,
			price: newVariant.price,
			sku: newVariant.sku,
			stock: newVariant.stock
		});
		if (ok) {
			newVariant = { values: {}, price: '', sku: '', stock: '' };
			addVariantOpen = false;
		}
	}

	async function deleteVariantRow(row: Row) {
		const ok = await confirmAction({
			title: m.shop_prod_delete_variant_title({ variant: row.title }),
			body: m.shop_prod_delete_variant_body(),
			confirmLabel: m.shop_admin_delete(),
			tone: 'critical'
		});
		if (ok && row.variant) await structural('deleteVariant', { variant_id: row.variant.id });
	}

	function variantMenu(row: Row): MenuAction[] {
		const v = row.variant;
		if (!v) return [];
		const extra = variantExtras[v.id];
		const items: MenuAction[] = [];
		if (v.status === 'archived') {
			items.push({
				label: m.shop_prod_restore_variant(),
				icon: ArchiveRestore,
				disabled: structureLocked,
				onSelect: () => structural('restoreVariant', { variant_id: v.id })
			});
		} else {
			items.push({
				label: m.shop_prod_archive_variant(),
				icon: Archive,
				disabled: structureLocked,
				onSelect: () => structural('archiveVariant', { variant_id: v.id })
			});
		}
		if (isAdmin && !variantsLocked && (extra?.deletable ?? true)) {
			items.push({
				label: m.shop_admin_delete(),
				icon: Trash2,
				tone: 'critical',
				disabled: structureLocked,
				onSelect: () => deleteVariantRow(row)
			});
		}
		return items;
	}

	// ── Collections ─────────────────────────────────────────────────
	const manualCollections = $derived(collections.filter((c) => c.kind === 'manual'));
	const collectionTitle = $derived(new Map(collections.map((c) => [c.id, c.title])));
	let collectionPickerOpen = $state(false);

	// ── Bundle component picker (#165) ──────────────────────────────
	const chosenIds = $derived(new Set(bundleComponents.map((c) => c.variantId)));
	/**
	 * How many bundles current stock can make, mirroring the server's
	 * min(floor(available / qty)). Advisory only.
	 */
	const bundleAvailability = $derived.by(() => {
		if (!isBundle || bundleComponents.length === 0) return 0;
		let min = Infinity;
		for (const row of bundleComponents) {
			const candidate = bundleCandidates.find((c) => c.variantId === row.variantId);
			const qty = Number(row.quantity);
			if (!candidate || !Number.isInteger(qty) || qty <= 0 || candidate.available === null) continue;
			min = Math.min(min, Math.floor(candidate.available / qty));
		}
		return min === Infinity ? 0 : Math.max(0, min);
	});

	// ── Dirty tracking ──────────────────────────────────────────────
	const snapshot = () =>
		JSON.stringify([
			titleEn,
			descEn,
			titleTh,
			descTh,
			status,
			vendor,
			productType,
			tags,
			[...selectedCollections].sort(),
			images,
			rows.map((r) => [r.key, fields[r.key]]),
			options,
			isBundle,
			bundleComponents,
			extraSnapshot?.() ?? ''
		]);
	const dirty = new DirtyState(snapshot());
	$effect(() => dirty.update(snapshot()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());
	/** Structure edits wait for a clean form (see structural()). */
	const structureLocked = $derived(dirty.dirty || saving || structBusy);

	function discard() {
		const fresh = initialValues();
		titleEn = fresh.titleEn;
		descEn = fresh.descEn;
		titleTh = fresh.titleTh;
		descTh = fresh.descTh;
		status = fresh.status;
		vendor = fresh.vendor;
		productType = fresh.productType;
		tags = fresh.tags;
		selectedCollections = fresh.collectionIds;
		images = fresh.images;
		fields = fresh.fields;
		options = fresh.options;
		isBundle = fresh.isBundle;
		bundleComponents = fresh.bundleComponents;
		onDiscard?.();
		resetKey += 1;
		dirty.reset(snapshot());
	}

	function clearAdjustments(keys?: string[]) {
		for (const key of keys ?? Object.keys(fields)) {
			if (fields[key]) fields[key].adjust = '';
		}
	}

	// ── Header ──────────────────────────────────────────────────────
	const savedTitle = $derived(
		localizedTitle(product?.localizations, locale) ?? product?.slug ?? ''
	);
	const pageTitle = $derived(isNew ? m.shop_admin_new_product() : savedTitle);

	let deleteForm = $state<HTMLFormElement | null>(null);
	async function deleteProduct() {
		const ok = await confirmAction({
			title: m.shop_admin_delete_confirm({ title: savedTitle }),
			body: m.shop_admin_delete_product_help(),
			confirmLabel: m.shop_admin_delete(),
			tone: 'critical'
		});
		if (ok) deleteForm?.requestSubmit();
	}

	const secondaryActions = $derived<MenuAction[]>(
		product && product.status === 'active'
			? [
					{
						label: m.shop_prod_view_storefront(),
						icon: ExternalLink,
						href: `/${locale}/products/${product.slug}`,
						external: true
					}
				]
			: []
	);
	const moreActions = $derived<MenuAction[]>(
		product
			? [
					{
						label: m.shop_admin_analytics(),
						icon: BarChart3,
						href: resolve('/(admin)/admin/shop/products/[id]/analytics', { id: product.id })
					},
					...(isAdmin
						? [{ label: m.shop_admin_delete(), icon: Trash2, tone: 'critical' as const, onSelect: deleteProduct }]
						: [])
				]
			: []
	);

	const localeStates = $derived([
		{ code: 'en', label: m.admin_article_content_en(), state: titleEn.trim() ? ('complete' as const) : ('missing' as const) },
		{ code: 'th', label: m.admin_article_content_th(), state: titleTh.trim() ? ('complete' as const) : ('untranslated' as const) }
	]);

	const inputClass =
		'h-11 w-full rounded-md border border-input bg-card px-3 text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9 sm:text-sm';
	const cellInput = 'h-11 w-full text-base tabular-nums sm:h-9 sm:text-sm';
</script>

{#snippet localeFields(code: string)}
	{@const en = code === 'en'}
	{#if !en && !titleTh.trim()}
		<p class="text-[13px] leading-[18px] text-[color:var(--admin-attention-text)]">{m.shop_prod_thai_missing_help()}</p>
	{/if}
	<label class="block">
		<span class="text-sm font-medium">
			{m.shop_admin_title()}{#if en}<span class="text-destructive" aria-hidden="true">*</span>{/if}
		</span>
		{#if en}
			<input name="title_en" bind:value={titleEn} required maxlength={200} readonly={locked('title')} aria-describedby={locked('title') ? 'tonbab-lock-note' : undefined} class="mt-1 {inputClass} {locked('title') ? lockedClass : ''}" />
		{:else}
			<input name="title_th" bind:value={titleTh} maxlength={200} lang="th" readonly={locked('title')} aria-describedby={locked('title') ? 'tonbab-lock-note' : undefined} class="mt-1 {inputClass} {locked('title') ? lockedClass : ''}" />
		{/if}
	</label>
	<div>
		<label for={`description_${code}`} class="text-sm font-medium">{m.shop_prod_description()}</label>
		<div class="mt-1">
			{#if locked('description')}
				<textarea
					id={`description_${code}`}
					name={`description_${code}`}
					readonly
					rows={8}
					aria-describedby="tonbab-lock-note"
					class="{inputClass} {lockedClass} min-h-40"
					value={en ? descEn : descTh}
				></textarea>
			{:else if en}
				<MarkdownEditor id="description_en" name="description_en" bind:value={descEn} rows={8} />
			{:else}
				<MarkdownEditor id="description_th" name="description_th" bind:value={descTh} rows={8} />
			{/if}
		</div>
	</div>
{/snippet}

{#snippet imageButton(row: Row)}
	{@const f = fields[row.key]}
	<div class="relative shrink-0">
		<button
			type="button"
			onclick={() => pickImage(row.key)}
			class="inline-flex min-h-11 min-w-11 items-center justify-center rounded-[var(--admin-radius-control)] md:min-h-0 md:min-w-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			aria-label={f?.mediaId
				? m.shop_prod_variant_image_replace({ variant: row.title })
				: m.shop_prod_variant_image_add({ variant: row.title })}
		>
			<Thumbnail src={f?.mediaId ? `/api/media/${f.mediaId}` : null} />
		</button>
		{#if f?.mediaId}
			<button
				type="button"
				onclick={() => (f.mediaId = '')}
				aria-label={m.shop_prod_variant_image_remove({ variant: row.title })}
				class="group absolute -right-3.5 -top-3.5 inline-flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:-right-2 md:-top-2 md:h-6 md:w-6"
			>
				<span class="inline-flex h-6 w-6 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm group-hover:text-foreground">
					<X class="h-3.5 w-3.5" aria-hidden="true" />
				</span>
			</button>
		{/if}
		<input type="hidden" name={`${row.prefix}_media`} value={f?.mediaId ?? ''} />
	</div>
{/snippet}

{#snippet marginFigures(key: string)}
	{@const mg = marginFor(key)}
	<div class="block">
		<span class="text-sm font-medium">{m.shop_prod_profit()}</span>
		<p class="mt-1 flex h-11 items-center text-sm tabular-nums sm:h-9">{mg ? money(mg.profitSatang) : '–'}</p>
	</div>
	<div class="block">
		<span class="text-sm font-medium">{m.shop_prod_margin()}</span>
		<p class="mt-1 flex h-11 items-center text-sm tabular-nums sm:h-9 {mg && mg.marginPercent < 0 ? 'text-[color:var(--admin-critical-text)]' : ''}">
			{mg ? `${formatNumber(mg.marginPercent, locale)}%` : '–'}
		</p>
	</div>
{/snippet}

{#snippet continueSellingField(row: Row)}
	{@const f = fields[row.key]}
	<input type="hidden" name={`${row.prefix}_continue_selling_present`} value="1" />
	<label class="flex items-start gap-2 text-sm">
		<input
			type="checkbox"
			name={`${row.prefix}_continue_selling`}
			bind:checked={f.continueSelling}
			class="mt-0.5 h-5 w-5 shrink-0 rounded border-input accent-primary sm:h-4 sm:w-4"
		/>
		<span>
			<span class="font-medium">{m.shop_prod_continue_selling()}</span>
			<span class="block text-[13px] leading-[18px] text-muted-foreground">{m.shop_prod_continue_selling_help()}</span>
		</span>
	</label>
{/snippet}

{#snippet weightField(row: Row, named: boolean)}
	{@const f = fields[row.key]}
	<div class="flex items-end gap-2">
		<label class="block min-w-0 flex-1 sm:max-w-[10rem]">
			<span class="text-sm font-medium">{m.shop_prod_weight()}</span>
			<Input
				name={named ? `${row.prefix}_weight` : undefined}
				inputmode="decimal"
				pattern={'[0-9]+(\\.[0-9]{1,3})?'}
				bind:value={f.weight}
				placeholder="0"
				readonly={locked('weight', row.key)}
				aria-describedby={locked('weight', row.key) ? 'tonbab-lock-note' : undefined}
				class="mt-1 {cellInput} {locked('weight', row.key) ? lockedClass : ''}"
			/>
		</label>
		<label class="block w-24">
			<span class="sr-only">{m.shop_prod_weight_unit()}</span>
			<Select name={named ? `${row.prefix}_weight_unit` : undefined} bind:value={f.weightUnit}>
				<option value="g">g</option>
				<option value="kg">kg</option>
			</Select>
		</label>
	</div>
	{#if named}<p class="text-[13px] leading-[18px] text-muted-foreground">{m.shop_prod_weight_help()}</p>{/if}
{/snippet}

<!--
	Cost, weight and overselling for one row of the variant grid. The
	popover's inputs carry no names (its content unmounts when closed);
	hidden inputs outside it post the values.
-->
{#snippet rowDetails(row: Row)}
	{@const f = fields[row.key]}
	{@const mg = marginFor(row.key)}
	<Popover.Root>
		<Popover.Trigger
			class="inline-flex min-h-11 max-w-full items-center gap-1.5 rounded-[var(--admin-radius-control)] px-1 text-left text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7"
		>
			<span class="truncate">
				{f.cost.trim()
					? m.shop_prod_cost_summary({ cost: f.cost.trim(), margin: mg ? `${formatNumber(mg.marginPercent, locale)}%` : '–' })
					: m.shop_prod_add_cost_weight()}
			</span>
			<span class="sr-only">{m.shop_prod_details_for({ variant: row.title })}</span>
		</Popover.Trigger>
		<Popover.Content align="start" class="w-80 space-y-3">
			<p class="text-sm font-medium">{row.title}</p>
			<label class="block">
				<span class="text-sm font-medium">{m.shop_prod_cost_per_item()} (฿)</span>
				<Input bind:value={f.cost} inputmode="decimal" placeholder="0.00" class="mt-1 {cellInput}" />
			</label>
			<div class="grid grid-cols-2 gap-3">{@render marginFigures(row.key)}</div>
			{@render weightField(row, false)}
			<label class="flex items-start gap-2 text-sm">
				<input type="checkbox" bind:checked={f.continueSelling} class="mt-0.5 h-5 w-5 shrink-0 rounded border-input accent-primary sm:h-4 sm:w-4" />
				<span class="font-medium">{m.shop_prod_continue_selling()}</span>
			</label>
			<div class="flex justify-end">
				<Popover.Close class="inline-flex h-11 items-center rounded-[var(--admin-radius-control)] md:h-9 bg-primary px-3 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
					{m.shop_prod_done()}
				</Popover.Close>
			</div>
		</Popover.Content>
	</Popover.Root>
	<input type="hidden" name={`${row.prefix}_cost`} value={f.cost} />
	<input type="hidden" name={`${row.prefix}_weight`} value={f.weight} />
	<input type="hidden" name={`${row.prefix}_weight_unit`} value={f.weightUnit} />
	<input type="hidden" name={`${row.prefix}_continue_selling_present`} value="1" />
	{#if f.continueSelling}<input type="hidden" name={`${row.prefix}_continue_selling`} value="on" />{/if}
{/snippet}

{#snippet stockControl(row: Row)}
	{@const v = row.variant}
	{@const f = fields[row.key]}
	{#if isNew}
		<label class="flex items-center gap-2">
			<span class="text-xs text-muted-foreground md:sr-only">{m.shop_prod_opening_stock()}</span>
			<Input
				type="number"
				min="0"
				step="1"
				inputmode="numeric"
				name={`${row.prefix}_stock`}
				bind:value={f.stock}
				placeholder="0"
				aria-label={m.shop_prod_opening_stock_for({ variant: row.title })}
				class="{cellInput} w-24 text-right"
			/>
		</label>
	{:else if v && managedElsewhere(v)}
		<span class="text-xs text-muted-foreground">{m.admin_apps_stock_managed_in({ name: stockOwner ?? '' })}</span>
	{:else if v?.inventory}
		{@const delta = adjustOf(row.key)}
		<Popover.Root>
			<Popover.Trigger
				class="inline-flex min-h-11 items-center gap-1.5 rounded-[var(--admin-radius-control)] border border-input bg-card px-2.5 text-sm tabular-nums hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-9"
			>
				<span class={v.inventory.available <= 0 ? 'text-[color:var(--admin-critical-text)]' : ''}>
					{m.shop_prod_available_count({ count: formatNumber(v.inventory.available, locale) })}
				</span>
				{#if delta !== 0}
					<span class="rounded bg-[color:var(--admin-info-subdued)] px-1 text-xs font-medium text-[color:var(--admin-info-text)]">
						{delta > 0 ? `+${delta}` : delta}
					</span>
				{/if}
				<Pencil class="h-3.5 w-3.5 text-muted-foreground" aria-hidden="true" />
				<span class="sr-only">{m.shop_prod_adjust_stock_for({ variant: row.title })}</span>
			</Popover.Trigger>
			<Popover.Content align="end" class="w-72">
				<p class="text-sm font-medium">{m.shop_prod_adjust_stock()} · {row.title}</p>
				<dl class="mt-2 grid grid-cols-3 gap-2 text-center text-xs">
					<div class="rounded border border-border p-1.5">
						<dt class="text-muted-foreground">{m.shop_admin_col_on_hand()}</dt>
						<dd class="text-sm font-medium tabular-nums">{formatNumber(v.inventory.onHand, locale)}</dd>
					</div>
					<div class="rounded border border-border p-1.5">
						<dt class="text-muted-foreground">{m.shop_admin_col_reserved()}</dt>
						<dd class="text-sm font-medium tabular-nums">{formatNumber(v.inventory.reserved, locale)}</dd>
					</div>
					<div class="rounded border border-border p-1.5">
						<dt class="text-muted-foreground">{m.shop_admin_col_available()}</dt>
						<dd class="text-sm font-medium tabular-nums">{formatNumber(v.inventory.available, locale)}</dd>
					</div>
				</dl>
				<!--
					A text field, not type=number: the iPhone number pad has no
					minus key, so taking stock away needs the ± button.
				-->
				<label for={`${row.prefix}-adjust-by`} class="mt-3 block text-sm font-medium">{m.shop_prod_adjust_by()}</label>
				<div class="mt-1 flex items-center gap-2">
					<Button
						type="button"
						variant="outline"
						size="icon"
						class="shrink-0"
						aria-label={m.shop_prod_adjust_flip_sign()}
						onclick={() => (f.adjust = flipSign(f.adjust))}
					>
						±
					</Button>
					<Input
						id={`${row.prefix}-adjust-by`}
						type="text"
						inputmode="numeric"
						pattern="[+\-]?[0-9]*"
						autocomplete="off"
						bind:value={f.adjust}
						placeholder="+5 / -2"
						class={cellInput}
					/>
				</div>
				<p class="mt-2 text-[13px] text-muted-foreground" aria-live="polite">
					{m.shop_prod_new_on_hand({ count: formatNumber(v.inventory.onHand + delta, locale) })}
				</p>
				<p class="mt-1 text-xs text-muted-foreground">{m.shop_prod_adjust_on_save()}</p>
				<div class="mt-3 flex justify-end">
					<Popover.Close class="inline-flex h-9 items-center rounded-[var(--admin-radius-control)] bg-primary px-3 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
						{m.shop_prod_done()}
					</Popover.Close>
				</div>
			</Popover.Content>
		</Popover.Root>
		<input type="hidden" name={`${row.prefix}_adjust`} value={delta === 0 ? '' : String(delta)} />
	{:else}
		<span class="text-xs text-muted-foreground">{m.shop_prod_inventory_untracked()}</span>
	{/if}
{/snippet}

<Page
	width="default"
	title={pageTitle}
	backHref={resolve('/(admin)/admin/shop/products')}
	backLabel={m.shop_admin_products()}
	primaryAction={isNew
		? undefined
		: {
				label: m.admin_save(),
				form: FORM_ID,
				loading: saving,
				loadingLabel: m.admin_saving(),
				disabled: !dirty.dirty
			}}
	{secondaryActions}
	{moreActions}
>
	{#snippet titleMeta()}
		{#if product}<StatusBadge domain="product" status={product.status} />{/if}
		{#if sync}<span class="inline-flex items-center rounded-full border border-border bg-muted px-2 py-0.5 text-xs font-medium">{m.psync_badge()}</span>{/if}
	{/snippet}

	{#if syncCard && sync}<div class="mb-4">{@render syncCard()}</div>{/if}

	<form
		id={FORM_ID}
		method="POST"
		action={isNew ? undefined : '?/save'}
		use:enhance={() => {
			saving = true;
			// Mutes the leave guard during the save, including the 303 to
			// the editor after a create.
			dirty.beginSave();
			return async ({ result, update }) => {
				await update({ reset: false });
				saving = false;
				if (result.type === 'success') {
					clearAdjustments();
					dirty.commit(snapshot());
					toast.success(m.admin_toast_saved());
				} else if (result.type === 'redirect') {
					dirty.commit(snapshot());
					toast.success(m.shop_prod_created());
				} else {
					if (result.type === 'failure') {
						const applied = (result.data as ProductFormState)?.applied;
						if (applied?.length) clearAdjustments(applied);
					}
					dirty.abortSave();
					toast.error(
						(result.type === 'failure' && (result.data as ProductFormState)?.error) ||
							m.admin_toast_error()
					);
				}
			};
		}}
	>
		{#if formState?.error}
			<Banner tone="critical" class="mb-4">{formState.error}</Banner>
		{/if}

		<ResourceLayout>
			{#snippet priority()}
				<Card title={m.shop_admin_status_section()}>
					<label class="block">
						<span class="sr-only">{m.shop_admin_status_section()}</span>
						<Select name="status" bind:value={status}>
							<option value="active">{m.shop_admin_status_active()}</option>
							<option value="draft">{m.status_draft()}</option>
							{#if !isNew}
								<option value="archived" disabled={!isAdmin && product?.status !== 'archived'}>
									{m.status_archived()}
								</option>
							{/if}
						</Select>
					</label>
					<p class="text-[13px] leading-[18px] text-muted-foreground">
						{status === 'active'
							? m.shop_prod_status_active_help()
							: status === 'archived'
								? m.shop_prod_status_archived_help()
								: m.shop_prod_status_draft_help()}
					</p>
				</Card>
			{/snippet}

			{#snippet main()}
				<Card title={m.shop_prod_title_description()}>
					<LocaleTabs locales={localeStates} bind:active={activeLocale} panel={localeFields} />
				</Card>

				<Card title={m.shop_prod_media()}>
					{#snippet action()}
						{#if images.length > 0 && images.length < MAX_PRODUCT_MEDIA}
							<Button type="button" variant="ghost" size="sm" onclick={() => (galleryPickerOpen = true)}>
								<ImagePlus aria-hidden="true" />
								{m.shop_prod_gallery_add()}
							</Button>
						{/if}
					{/snippet}
					<input type="hidden" name="gallery_present" value="1" />
					<input type="hidden" name="featured_media_id" value={images[0]?.mediaId ?? ''} />
					{#if images.length === 0}
						<button
							type="button"
							onclick={() => (galleryPickerOpen = true)}
							class="flex w-full flex-col items-center justify-center gap-2 rounded-[var(--admin-radius-control)] border border-dashed border-input px-4 py-8 text-sm text-muted-foreground hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
						>
							<ImagePlus class="h-6 w-6" aria-hidden="true" />
							<span class="font-medium text-foreground">{m.shop_prod_gallery_add()}</span>
							<span>{single ? m.shop_prod_featured_help_single() : m.shop_prod_featured_help()}</span>
						</button>
					{:else}
						<p id="gallery-help" class="text-[13px] leading-[18px] text-muted-foreground">{m.shop_prod_gallery_help()}</p>
						<ol class="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4" aria-label={m.shop_prod_gallery_label()} aria-describedby="gallery-help">
							{#each images as image, i (image.mediaId)}
								<li
									draggable="true"
									ondragstart={(e) => {
										dragFrom = i;
										e.dataTransfer?.setData('text/plain', image.mediaId);
										if (e.dataTransfer) e.dataTransfer.effectAllowed = 'move';
									}}
									ondragover={(e) => {
										e.preventDefault();
										dragOver = i;
									}}
									ondragleave={() => {
										if (dragOver === i) dragOver = null;
									}}
									ondrop={(e) => {
										e.preventDefault();
										onDrop(i);
									}}
									ondragend={() => (dragFrom = dragOver = null)}
									class="min-w-0 rounded-[var(--admin-radius-control)] border bg-card p-1.5 {dragOver === i && dragFrom !== i
										? 'border-primary ring-2 ring-primary'
										: 'border-border'} {dragFrom === i ? 'opacity-50' : ''}"
								>
									<div class="relative">
										<img
											src={`/api/media/${image.mediaId}`}
											alt={image.alt || m.shop_prod_gallery_image_n({ n: String(i + 1) })}
											class="aspect-square w-full rounded-[calc(var(--admin-radius-control)-2px)] bg-muted object-cover"
											loading="lazy"
											draggable="false"
										/>
										<span class="pointer-events-none absolute left-1 top-1 inline-flex items-center gap-1 rounded bg-card/90 px-1.5 py-0.5 text-xs font-medium shadow-sm">
											<GripVertical class="hidden h-3.5 w-3.5 text-muted-foreground sm:block" aria-hidden="true" />
											{i === 0 ? m.shop_prod_gallery_featured() : String(i + 1)}
										</span>
										<button
											type="button"
											onclick={() => removeImage(i)}
											aria-label={m.shop_prod_gallery_remove({ n: String(i + 1) })}
											class="group absolute right-0 top-0 inline-flex h-11 w-11 items-center justify-center rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:right-0.5 md:top-0.5 md:h-9 md:w-9"
										>
											<span class="inline-flex h-8 w-8 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm group-hover:text-foreground">
												<X class="h-4 w-4" aria-hidden="true" />
											</span>
										</button>
									</div>
									<div class="mt-1.5 flex items-center gap-1">
										<button
											type="button"
											id={`gallery-earlier-${image.mediaId}`}
											onclick={() => moveImage(i, i - 1, 'earlier')}
											disabled={i === 0}
											aria-label={m.shop_prod_gallery_move_earlier({ n: String(i + 1) })}
											class="inline-flex h-11 flex-1 items-center justify-center rounded-[var(--admin-radius-control)] border border-input text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
										>
											<ArrowLeft class="h-4 w-4" aria-hidden="true" />
										</button>
										<button
											type="button"
											id={`gallery-later-${image.mediaId}`}
											onclick={() => moveImage(i, i + 1, 'later')}
											disabled={i === images.length - 1}
											aria-label={m.shop_prod_gallery_move_later({ n: String(i + 1) })}
											class="inline-flex h-11 flex-1 items-center justify-center rounded-[var(--admin-radius-control)] border border-input text-muted-foreground hover:bg-muted hover:text-foreground disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8"
										>
											<ArrowRight class="h-4 w-4" aria-hidden="true" />
										</button>
									</div>
									<label class="mt-1.5 block">
										<span class="sr-only">{m.shop_prod_gallery_alt_for({ n: String(i + 1) })}</span>
										<input
											bind:value={image.alt}
											maxlength={500}
											placeholder={m.shop_prod_gallery_alt()}
											class="h-11 w-full min-w-0 rounded-[var(--admin-radius-control)] border border-input bg-card px-2 text-base focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:text-xs"
										/>
									</label>
									<input type="hidden" name="gallery_media_id" value={image.mediaId} />
									<input type="hidden" name="gallery_alt" value={image.alt} />
								</li>
							{/each}
						</ol>
					{/if}
					<p class="sr-only" aria-live="polite">{galleryStatus}</p>
				</Card>

				{#if single}
					{@const row = rows[0]}
					{@const f = fields[row.key]}
					{#if f}
						{#if isNew}<input type="hidden" name="variant_key" value={row.key} />{/if}
						<input type="hidden" name={`${row.prefix}_media`} value={f.mediaId} />
						<Card title={m.shop_prod_pricing()}>
							<div class="grid gap-4 sm:grid-cols-2">
								<label class="block">
									<span class="text-sm font-medium">{m.shop_admin_col_price()} (฿)<span class="text-destructive" aria-hidden="true">*</span></span>
									<Input
										name={`${row.prefix}_price`}
										inputmode="decimal"
										pattern={'[0-9]+(\\.[0-9]{1,2})?'}
										required
										bind:value={f.price}
										placeholder="0.00"
										readonly={locked('price', row.key)}
										aria-describedby={locked('price', row.key) ? 'tonbab-lock-note' : undefined}
										class="mt-1 {cellInput} {locked('price', row.key) ? lockedClass : ''}"
									/>
								</label>
								<label class="block">
									<span class="text-sm font-medium">{m.shop_admin_col_compare_at()} (฿)</span>
									<Input
										name={`${row.prefix}_compare_at`}
										inputmode="decimal"
										pattern={'[0-9]+(\\.[0-9]{1,2})?'}
										bind:value={f.compareAt}
										placeholder="0.00"
										class="mt-1 {cellInput}"
									/>
								</label>
							</div>
							<div class="grid gap-4 border-t border-border pt-4 sm:grid-cols-3">
								<label class="block">
									<span class="text-sm font-medium">{m.shop_prod_cost_per_item()} (฿)</span>
									<Input
										name={`${row.prefix}_cost`}
										inputmode="decimal"
										pattern={'[0-9]+(\\.[0-9]{1,2})?'}
										bind:value={f.cost}
										placeholder="0.00"
										readonly={locked('cost', row.key)}
										aria-describedby={locked('cost', row.key) ? 'cost-help tonbab-lock-note' : 'cost-help'}
										class="mt-1 {cellInput} {locked('cost', row.key) ? lockedClass : ''}"
									/>
								</label>
								{@render marginFigures(row.key)}
								<p id="cost-help" class="text-[13px] leading-[18px] text-muted-foreground sm:col-span-3">{m.shop_prod_cost_help()}</p>
							</div>
						</Card>
						<Card title={m.shop_prod_inventory()}>
							<div class="grid gap-4 sm:grid-cols-2">
								<label class="block">
									<span class="text-sm font-medium">{m.shop_admin_col_sku()}</span>
									<Input name={`${row.prefix}_sku`} bind:value={f.sku} maxlength={64} readonly={locked('sku', row.key)} aria-describedby={locked('sku', row.key) ? 'tonbab-lock-note' : undefined} class="mt-1 font-mono {cellInput} {locked('sku', row.key) ? lockedClass : ''}" />
								</label>
								<label class="block">
									<span class="text-sm font-medium">{m.shop_prod_barcode()}</span>
									<Input name={`${row.prefix}_barcode`} bind:value={f.barcode} maxlength={64} readonly={locked('barcode', row.key)} aria-describedby={locked('barcode', row.key) ? 'tonbab-lock-note' : undefined} class="mt-1 font-mono {cellInput} {locked('barcode', row.key) ? lockedClass : ''}" />
								</label>
							</div>
							{#if isNew}
								<label class="block sm:max-w-[12rem]">
									<span class="text-sm font-medium">{m.shop_prod_opening_stock()}</span>
									<Input
										type="number"
										min="0"
										step="1"
										inputmode="numeric"
										name={`${row.prefix}_stock`}
										bind:value={f.stock}
										placeholder="0"
										class="mt-1 {cellInput}"
									/>
								</label>
							{:else}
								<div class="flex flex-wrap items-center justify-between gap-3">
									<span class="text-sm font-medium">{m.shop_admin_col_stock()}</span>
									{@render stockControl(row)}
								</div>
							{/if}
							{@render continueSellingField(row)}
						</Card>
						<Card title={m.shop_prod_shipping()}>
							{@render weightField(row, true)}
						</Card>
					{/if}
				{/if}

				<Card title={m.shop_admin_variants()}>
					{#if isNew}
						<div class="space-y-3">
							{#if options.length === 0}
								<p class="text-sm text-muted-foreground">{m.shop_prod_options_intro()}</p>
							{/if}
							{#each options as opt, i (i)}
								{@const parsed = parsedOptions[i]}
								<fieldset class="rounded-[var(--admin-radius-control)] border border-border p-3">
									<legend class="px-1 text-xs font-medium text-muted-foreground">{m.shop_prod_option_n({ n: String(i + 1) })}</legend>
									<div class="grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,1fr)_auto] sm:items-end">
										<label class="block">
											<span class="text-sm font-medium">{m.shop_prod_option_name()}</span>
											<Input bind:value={opt.name} placeholder={m.shop_prod_option_name_placeholder()} maxlength={100} class="mt-1 {cellInput}" />
										</label>
										<label class="block">
											<span class="text-sm font-medium">{m.shop_prod_option_values()}</span>
											<Input bind:value={opt.values} placeholder={m.shop_prod_option_values_placeholder()} class="mt-1 {cellInput}" />
										</label>
										<Button
											type="button"
											variant="ghost"
											class="h-11 text-[color:var(--admin-critical-text)] sm:h-9"
											onclick={() => (options = options.filter((_, j) => j !== i))}
										>
											<X aria-hidden="true" />
											{m.shop_prod_option_remove()}
										</Button>
									</div>
									{#if parsed.name && parsed.values.length === 0}
										<p class="mt-2 text-[13px] text-[color:var(--admin-attention-text)]">{m.shop_prod_option_needs_values()}</p>
									{:else if parsed.values.length > 0}
										<p class="mt-2 flex flex-wrap gap-1.5">
											{#each parsed.values as value (value)}
												<span class="rounded-full border border-border bg-muted px-2 py-0.5 text-xs">{value}</span>
											{/each}
										</p>
									{/if}
								</fieldset>
							{/each}
							{#each liveOptions as opt (opt.name)}
								<input type="hidden" name="option_name" value={opt.name} />
								<input type="hidden" name="option_values" value={opt.values.join(',')} />
							{/each}
							{#if options.length < MAX_OPTIONS}
								<Button type="button" variant="outline" size="sm" onclick={() => (options = [...options, { name: '', values: '' }])}>
									<Plus aria-hidden="true" />
									{options.length === 0 ? m.shop_prod_add_options() : m.shop_prod_add_another_option()}
								</Button>
							{/if}
						</div>
					{:else if product}
						<!-- Structure edits post at once (see structural()); while
						     the form has unsaved edits they are disabled. -->
						<div class="space-y-3">
							{#if variantsLocked}
								<p class="text-[13px] leading-[18px] text-muted-foreground">{m.shop_prod_variants_managed_tonbab()}</p>
							{:else if dirty.dirty}
								<p class="text-[13px] leading-[18px] text-[color:var(--admin-attention-text)]">{m.shop_prod_structure_save_first()}</p>
							{/if}
							{#each product.options as opt (opt.id)}
								<fieldset class="rounded-[var(--admin-radius-control)] border border-border p-3">
									<legend class="px-1 text-sm font-medium">{opt.name}</legend>
									<ul class="flex flex-wrap gap-1.5" aria-label={m.shop_prod_option_values_of({ option: opt.name })}>
										{#each opt.values as value (value.id)}
											<li class="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted py-0.5 pl-2.5 text-sm {variantsLocked || usedValueIds.has(value.id) || opt.values.length <= 1 ? 'pr-2.5' : 'pr-1'}">
												<span class="truncate">{value.value}</span>
												{#if !variantsLocked && !usedValueIds.has(value.id) && opt.values.length > 1}
													<button
														type="button"
														disabled={structureLocked}
														onclick={() => structural('removeOptionValue', { value_id: value.id })}
														aria-label={m.admin_chip_remove({ label: value.value })}
														class="-my-2.5 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground md:my-0 md:mr-0 md:h-6 md:w-6 disabled:opacity-40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
													>
														<X class="h-3.5 w-3.5" aria-hidden="true" />
													</button>
												{/if}
											</li>
										{/each}
									</ul>
									{#if !variantsLocked}
									<div class="mt-2 flex gap-2">
										<label class="block min-w-0 flex-1 sm:max-w-xs">
											<span class="sr-only">{m.shop_prod_new_value_for({ option: opt.name })}</span>
											<Input
												bind:value={() => newValue[opt.id] ?? '', (v) => (newValue[opt.id] = v)}
												placeholder={m.shop_prod_add_value_placeholder()}
												maxlength={100}
												disabled={structureLocked}
												onkeydown={(e: KeyboardEvent) => {
													if (e.key === 'Enter') {
														e.preventDefault();
														addValue(opt.id);
													}
												}}
												class={cellInput}
											/>
										</label>
										<Button
											type="button"
											variant="outline"
											class="h-11 sm:h-9"
											disabled={structureLocked || !(newValue[opt.id] ?? '').trim()}
											onclick={() => addValue(opt.id)}
										>
											<Plus aria-hidden="true" />
											{m.shop_prod_add_value()}
										</Button>
									</div>
									{/if}
								</fieldset>
							{/each}
							{#if !variantsLocked && product.options.length < MAX_OPTIONS}
								<details class="rounded-[var(--admin-radius-control)] border border-dashed border-input p-3">
									<summary class="flex min-h-11 cursor-pointer items-center text-sm font-medium md:min-h-9">
										{product.options.length === 0 ? m.shop_prod_add_options() : m.shop_prod_add_another_option()}
									</summary>
									<p class="mt-2 text-[13px] leading-[18px] text-muted-foreground">{m.shop_prod_add_option_existing_help()}</p>
									<div class="mt-2 grid gap-3 sm:grid-cols-[minmax(0,12rem)_minmax(0,12rem)_auto] sm:items-end">
										<label class="block">
											<span class="text-sm font-medium">{m.shop_prod_option_name()}</span>
											<Input bind:value={newOptionName} placeholder={m.shop_prod_option_name_placeholder()} maxlength={100} disabled={structureLocked} class="mt-1 {cellInput}" />
										</label>
										<label class="block">
											<span class="text-sm font-medium">{m.shop_prod_first_value()}</span>
											<Input bind:value={newOptionValue} maxlength={100} disabled={structureLocked} class="mt-1 {cellInput}" />
										</label>
										<Button
											type="button"
											variant="outline"
											class="h-11 sm:h-9"
											disabled={structureLocked || !newOptionName.trim() || !newOptionValue.trim()}
											onclick={addOptionAxis}
										>
											{m.shop_prod_add_option_button()}
										</Button>
									</div>
								</details>
							{/if}
							{#if !variantsLocked && product.options.length > 0}
								<Popover.Root bind:open={addVariantOpen}>
									<Popover.Trigger
										disabled={structureLocked}
										class="inline-flex h-11 items-center gap-1.5 rounded-[var(--admin-radius-control)] border border-input bg-card px-3 text-sm font-medium hover:bg-muted disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
									>
										<Plus class="h-4 w-4" aria-hidden="true" />
										{m.shop_prod_add_variant()}
									</Popover.Trigger>
									<Popover.Content align="start" class="w-80 space-y-3">
										<p class="text-sm font-medium">{m.shop_prod_add_variant()}</p>
										{#each product.options as opt (opt.id)}
											<label class="block">
												<span class="text-sm font-medium">{opt.name}</span>
												<Select bind:value={() => newVariant.values[opt.id] ?? '', (v) => (newVariant.values[opt.id] = v)} class="mt-1">
													<option value="">{m.shop_prod_choose_value()}</option>
													{#each opt.values as value (value.id)}
														<option value={value.id}>{value.value}</option>
													{/each}
												</Select>
											</label>
										{/each}
										<div class="grid grid-cols-2 gap-3">
											<label class="block">
												<span class="text-sm font-medium">{m.shop_admin_col_price()} (฿)</span>
												<Input bind:value={newVariant.price} inputmode="decimal" placeholder="0.00" class="mt-1 {cellInput}" />
											</label>
											<label class="block">
												<span class="text-sm font-medium">{m.shop_prod_opening_stock()}</span>
												<Input bind:value={newVariant.stock} type="number" min="0" step="1" inputmode="numeric" placeholder="0" class="mt-1 {cellInput}" />
											</label>
										</div>
										<label class="block">
											<span class="text-sm font-medium">{m.shop_admin_col_sku()}</span>
											<Input bind:value={newVariant.sku} maxlength={64} class="mt-1 font-mono {cellInput}" />
										</label>
										<p class="text-xs text-muted-foreground">{m.shop_prod_add_variant_help()}</p>
										<div class="flex justify-end">
											<Button type="button" size="sm" disabled={structBusy} onclick={submitNewVariant}>{m.shop_prod_add_variant()}</Button>
										</div>
									</Popover.Content>
								</Popover.Root>
							{/if}
						</div>
					{/if}

					{#if !single}
						<div class="flex min-h-9 flex-wrap items-center gap-2">
							{#if selectedRows.length > 0}
								<span class="text-sm font-medium">{m.shop_prod_selected_count({ count: String(selectedRows.length) })}</span>
								<Popover.Root bind:open={bulkOpen}>
									<Popover.Trigger class="inline-flex h-9 items-center gap-1.5 rounded-[var(--admin-radius-control)] border border-input bg-card px-3 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
										<Pencil class="h-4 w-4" aria-hidden="true" />
										{m.shop_prod_edit_selected()}
									</Popover.Trigger>
									<Popover.Content class="w-80">
										<p class="text-sm font-medium">{m.shop_prod_edit_selected_title({ count: String(selectedRows.length) })}</p>
										<p class="mt-1 text-xs text-muted-foreground">{m.shop_prod_edit_selected_help()}</p>
										<div class="mt-3 grid grid-cols-2 gap-3">
											<label class="block">
												<span class="text-sm font-medium">{m.shop_admin_col_price()} (฿)</span>
												<Input bind:value={bulkPrice} inputmode="decimal" placeholder="0.00" class="mt-1 {cellInput}" />
											</label>
											<label class="block">
												<span class="text-sm font-medium">{m.shop_admin_col_compare_at()} (฿)</span>
												<Input bind:value={bulkCompare} inputmode="decimal" placeholder="0.00" class="mt-1 {cellInput}" />
											</label>
											<label class="block">
												<span class="text-sm font-medium">{m.shop_prod_cost_per_item()} (฿)</span>
												<Input bind:value={bulkCost} inputmode="decimal" placeholder="0.00" class="mt-1 {cellInput}" />
											</label>
											<label class="block">
												<span class="text-sm font-medium">{isNew ? m.shop_prod_opening_stock() : m.shop_prod_adjust_by()}</span>
												<Input bind:value={bulkStock} type="number" step="1" inputmode="numeric" class="mt-1 {cellInput}" />
											</label>
										</div>
										<div class="mt-3 flex justify-end gap-2">
											<Button type="button" size="sm" onclick={applyBulk}>{m.shop_prod_apply_to_selected()}</Button>
										</div>
									</Popover.Content>
								</Popover.Root>
								<Button type="button" variant="ghost" size="sm" onclick={() => (selectedRows = [])}>{m.shop_prod_clear_selection()}</Button>
							{:else}
								<span class="text-[13px] text-muted-foreground">{m.shop_prod_variants_help({ count: String(rows.length) })}</span>
							{/if}
						</div>

						<div class="-mx-4 overflow-x-auto sm:-mx-5">
							<table class="w-full text-sm">
								<caption class="sr-only">{m.shop_admin_variants()}</caption>
								<thead class="hidden border-y border-border bg-muted/50 text-left text-xs font-medium text-muted-foreground md:table-header-group">
									<tr>
										<th scope="col" class="py-2 pl-4 pr-2 sm:pl-5">
											<span class="flex items-center gap-3">
												<input
													type="checkbox"
													checked={allSelected}
													indeterminate={selectedRows.length > 0 && !allSelected}
													onchange={() => (selectedRows = allSelected ? [] : rows.map((r) => r.key))}
													aria-label={m.shop_prod_select_all_variants()}
													class="h-4 w-4 rounded border-input accent-primary"
												/>
												{isNew ? m.shop_prod_variant_and_opening_stock() : m.shop_prod_variant_and_stock()}
											</span>
										</th>
										<th scope="col" class="px-2 py-2">{m.shop_prod_price_compare_at()}</th>
										<th scope="col" class="py-2 pl-2 pr-4 sm:pr-5">{m.shop_prod_sku_barcode()}</th>
									</tr>
								</thead>
								<tbody class="divide-y divide-border border-b border-border md:border-b-0">
									{#each rows as row (row.key)}
										{@const f = fields[row.key]}
										{#if f}
											<tr class="grid grid-cols-2 gap-x-3 gap-y-2 px-4 py-3 sm:px-5 md:table-row md:p-0 {row.variant?.status === 'archived' ? 'bg-muted/40' : ''}">
												<td class="col-span-2 md:table-cell md:py-2 md:pl-5 md:pr-2">
													{#if isNew}<input type="hidden" name="variant_key" value={row.key} />{/if}
													<div class="flex min-w-0 items-center gap-3">
														<label class="-m-3 inline-flex shrink-0 p-3 md:m-0 md:p-0">
														<input
															type="checkbox"
															checked={selectedRows.includes(row.key)}
															onchange={() =>
																(selectedRows = selectedRows.includes(row.key)
																	? selectedRows.filter((k) => k !== row.key)
																	: [...selectedRows, row.key])}
															aria-label={m.admin_select_row_named({ label: row.title })}
															class="h-5 w-5 shrink-0 rounded border-input accent-primary md:h-4 md:w-4"
														/>
														</label>
														{@render imageButton(row)}
														<span class="min-w-0 flex-1 space-y-1">
															<span class="block truncate font-medium md:max-w-[11rem]">
																{row.title}{#if row.variant?.status === 'archived'}<span class="font-normal text-muted-foreground"> · {m.status_archived()}</span>{/if}
															</span>
															{@render stockControl(row)}
															{@render rowDetails(row)}
														</span>
														{#if row.variant}
															<ActionMenu
																items={variantMenu(row)}
																label={m.shop_prod_variant_actions({ variant: row.title })}
																iconOnly
																variant="ghost"
																size="sm"
																triggerClass="h-11 w-11 shrink-0 sm:h-9 sm:w-9"
															/>
														{/if}
													</div>
												</td>
												<!-- Compare-at under price, as SKU sits over barcode: four
												     inputs side by side cut the SKU column off in the 1000px
												     page's main column (1280 and 1440 wide). -->
												<td class="col-span-2 grid grid-cols-2 gap-3 md:table-cell md:space-y-1.5 md:px-2 md:py-2">
													<label class="block">
														<span class="text-xs text-muted-foreground md:sr-only">{m.shop_admin_col_price()} (฿)</span>
														<Input
															name={`${row.prefix}_price`}
															inputmode="decimal"
															pattern={'[0-9]+(\\.[0-9]{1,2})?'}
															required
															bind:value={f.price}
															readonly={locked('price', row.key)}
															aria-describedby={locked('price', row.key) ? 'tonbab-lock-note' : undefined}
															aria-label={m.shop_admin_variant_price_label({ variant: row.title })}
															class="{cellInput} text-right md:w-22 {locked('price', row.key) ? lockedClass : ''}"
														/>
													</label>
													<label class="block">
														<span class="text-xs text-muted-foreground md:sr-only">{m.shop_admin_col_compare_at()} (฿)</span>
														<Input
															name={`${row.prefix}_compare_at`}
															inputmode="decimal"
															pattern={'[0-9]+(\\.[0-9]{1,2})?'}
															bind:value={f.compareAt}
															placeholder="—"
															aria-label={m.shop_admin_variant_compare_at_label({ variant: row.title })}
															class="{cellInput} text-right md:w-22"
														/>
													</label>
												</td>
												<!-- SKU above barcode: keeps a 20-character SKU readable
												     without pushing the grid past the main column. -->
												<td class="col-span-2 grid grid-cols-1 gap-2 sm:grid-cols-2 sm:gap-3 md:table-cell md:space-y-1.5 md:py-2 md:pl-2 md:pr-5">
													<label class="block">
														<span class="text-xs text-muted-foreground md:sr-only">{m.shop_admin_col_sku()}</span>
														<Input
															name={`${row.prefix}_sku`}
															bind:value={f.sku}
															title={f.sku || undefined}
															maxlength={64}
															placeholder={m.shop_admin_col_sku()}
															readonly={locked('sku', row.key)}
															aria-describedby={locked('sku', row.key) ? 'tonbab-lock-note' : undefined}
															aria-label={m.shop_admin_variant_sku_label({ variant: row.title })}
															class="{cellInput} font-mono md:w-32 {locked('sku', row.key) ? lockedClass : ''}"
														/>
													</label>
													<label class="block">
														<span class="text-xs text-muted-foreground md:sr-only">{m.shop_prod_barcode()}</span>
														<Input
															name={`${row.prefix}_barcode`}
															bind:value={f.barcode}
															title={f.barcode || undefined}
															maxlength={64}
															placeholder={m.shop_prod_barcode()}
															readonly={locked('barcode', row.key)}
															aria-describedby={locked('barcode', row.key) ? 'tonbab-lock-note' : undefined}
															aria-label={m.shop_prod_variant_barcode_label({ variant: row.title })}
															class="{cellInput} font-mono md:w-32 {locked('barcode', row.key) ? lockedClass : ''}"
														/>
													</label>
												</td>
											</tr>
										{/if}
									{/each}
								</tbody>
							</table>
						</div>
					{/if}
				</Card>

				{#if !isNew}
					<!-- Bundle contents (#165). The bundle's PRICE is the variant's
					     own price above; this only decides which stock a sale draws. -->
					<Card title={m.shop_admin_bundle_section()}>
						<label class="flex items-center gap-2 text-sm">
							<input type="checkbox" name="is_bundle" bind:checked={isBundle} class="h-5 w-5 rounded border-input accent-primary sm:h-4 sm:w-4" />
							{m.shop_admin_is_bundle()}
						</label>
						<p class="text-[13px] leading-[18px] text-muted-foreground">{m.shop_admin_bundle_help()}</p>
						{#if isBundle}
							{#if bundleCandidates.length === 0}
								<p class="text-sm text-muted-foreground">{m.shop_admin_bundle_no_candidates()}</p>
							{:else}
								{#if bundleComponents.length === 0}
									<p class="text-sm text-muted-foreground">{m.shop_admin_bundle_none()}</p>
								{/if}
								{#each bundleComponents as component, index (index)}
									<div class="grid gap-2 sm:grid-cols-[minmax(0,1fr)_7rem_auto] sm:items-end">
										<label class="block">
											<span class="text-xs font-medium">{m.shop_admin_bundle_component()}</span>
											<Select name="bundle_component_variant" bind:value={component.variantId} class="mt-1">
												<option value="">{m.shop_admin_bundle_choose()}</option>
												{#each bundleCandidates as candidate (candidate.variantId)}
													{#if candidate.variantId === component.variantId || !chosenIds.has(candidate.variantId)}
														<option value={candidate.variantId}>
															{candidate.productTitle}{variantLabel(candidate.variantTitle) ? ` — ${variantLabel(candidate.variantTitle)}` : ''}{candidate.sku
																? ` (${candidate.sku})`
																: ''}
														</option>
													{/if}
												{/each}
											</Select>
										</label>
										<label class="block">
											<span class="text-xs font-medium">{m.shop_admin_bundle_quantity()}</span>
											<Input
												name="bundle_component_qty"
												type="number"
												min="1"
												step="1"
												bind:value={component.quantity}
												class="mt-1 {cellInput} text-right"
											/>
										</label>
										<Button
											type="button"
											variant="ghost"
											class="h-11 text-[color:var(--admin-critical-text)] sm:h-9"
											onclick={() => (bundleComponents = bundleComponents.filter((_, i) => i !== index))}
										>
											{m.shop_admin_bundle_remove()}
										</Button>
									</div>
								{/each}
								<div class="flex flex-wrap items-center justify-between gap-3">
									<Button
										type="button"
										variant="outline"
										size="sm"
										onclick={() => (bundleComponents = [...bundleComponents, { variantId: '', quantity: '1' }])}
									>
										{m.shop_admin_bundle_add_component()}
									</Button>
									{#if bundleComponents.length > 0}
										<p class="text-xs tabular-nums text-muted-foreground">
											{m.shop_admin_bundle_availability({ count: bundleAvailability })}
										</p>
									{/if}
								</div>
							{/if}
						{/if}
					</Card>
				{/if}

				<!-- Search engine listing: the SEO panel plugs in here. -->
				{#if seo}{@render seo({ titleEn, descEn, titleTh, descTh, saving })}{/if}

				{#if product && isAdmin}
					<div class="flex justify-start">
						<Button type="button" variant="ghost" class="text-[color:var(--admin-critical-text)]" onclick={deleteProduct}>
							<Trash2 aria-hidden="true" />
							{m.shop_admin_delete_product()}
						</Button>
					</div>
				{/if}
			{/snippet}

			{#snippet aside()}
				<Card title={m.shop_prod_organisation()}>
					{#key resetKey}
						<div class="space-y-1.5">
							<label for="product-vendor" class="block text-sm font-medium">{m.shop_admin_vendor()}</label>
							{#if locked('vendor')}
								<input id="product-vendor" name="vendor" value={vendor} readonly aria-describedby="tonbab-lock-note" class="{inputClass} {lockedClass}" />
							{:else}
							<div class="flex items-center gap-1">
								<Combobox
									id="product-vendor"
									name="vendor"
									options={vendors.map((v) => ({ value: v, label: v }))}
									bind:value={vendor}
									allowCreate
									class="min-w-0 flex-1"
								/>
								{#if vendor}
									<Button type="button" variant="ghost" size="sm" class="h-11 w-11 p-0 sm:h-9 sm:w-9" aria-label={m.shop_prod_clear_field({ field: m.shop_admin_vendor() })} onclick={() => { vendor = ''; resetKey += 1; }}>
										<X aria-hidden="true" />
									</Button>
								{/if}
							</div>
							{/if}
						</div>
						<div class="space-y-1.5">
							<label for="product-type" class="block text-sm font-medium">{m.shop_admin_product_type()}</label>
							<div class="flex items-center gap-1">
								<Combobox
									id="product-type"
									name="product_type"
									options={productTypes.map((v) => ({ value: v, label: v }))}
									bind:value={productType}
									allowCreate
									class="min-w-0 flex-1"
								/>
								{#if productType}
									<Button type="button" variant="ghost" size="sm" class="h-11 w-11 p-0 sm:h-9 sm:w-9" aria-label={m.shop_prod_clear_field({ field: m.shop_admin_product_type() })} onclick={() => { productType = ''; resetKey += 1; }}>
										<X aria-hidden="true" />
									</Button>
								{/if}
							</div>
						</div>
					{/key}

					<div class="space-y-1.5">
						<div class="flex items-center justify-between gap-2">
							<span id="product-collections-label" class="text-sm font-medium">{m.shop_admin_collections()}</span>
							{#if manualCollections.length > 0}
								<Button type="button" variant="ghost" size="sm" onclick={() => (collectionPickerOpen = true)}>
									{selectedCollections.length ? m.shop_prod_edit_collections() : m.shop_prod_add_collections()}
								</Button>
							{/if}
						</div>
						{#if selectedCollections.length}
							<ul class="flex flex-wrap gap-1.5" aria-labelledby="product-collections-label">
								{#each selectedCollections as id (id)}
									<li class="inline-flex max-w-full items-center gap-1 rounded-full border border-border bg-muted py-0.5 pl-2.5 pr-1 text-sm">
										<span class="truncate">{collectionTitle.get(id) ?? id}</span>
										<button
											type="button"
											onclick={() => (selectedCollections = selectedCollections.filter((c) => c !== id))}
											aria-label={m.admin_chip_remove({ label: collectionTitle.get(id) ?? id })}
											class="-my-2.5 -mr-2 inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground md:my-0 md:mr-0 md:h-6 md:w-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
										>
											<X class="h-3.5 w-3.5" aria-hidden="true" />
										</button>
										<input type="hidden" name="collection_ids" value={id} />
									</li>
								{/each}
							</ul>
						{:else}
							<p class="text-[13px] text-muted-foreground">
								{manualCollections.length ? m.shop_prod_no_collections() : m.shop_admin_no_collections()}
							</p>
						{/if}
					</div>

					<div class="space-y-1.5">
						<span class="block text-sm font-medium">{m.shop_prod_tags()}</span>
						<ChipInput name="tags" bind:values={tags} label={m.shop_prod_tags()} placeholder={m.shop_prod_tags_placeholder()} />
					</div>
				</Card>
			{/snippet}
		</ResourceLayout>

		<SaveBar
			dirty={dirty.dirty}
			{saving}
			saveLabel={isNew ? m.shop_admin_create_product() : undefined}
			alwaysVisible={isNew}
			onDiscard={isNew ? undefined : discard}
			discardConfirm
		/>
	</form>
</Page>

{#if product}
	<form
		bind:this={deleteForm}
		method="POST"
		action="?/delete"
		class="hidden"
		use:enhance={() => {
			dirty.beginSave();
			return async ({ result, update }) => {
				await update();
				if (result.type !== 'redirect') {
					dirty.abortSave();
					toast.error(m.admin_toast_error());
				}
			};
		}}
	></form>
{/if}

<MediaPicker
	bind:open={pickerOpen}
	onSelect={(media) => {
		if (pickerKey && fields[pickerKey]) fields[pickerKey].mediaId = media.id;
	}}
/>

<MediaPicker
	bind:open={galleryPickerOpen}
	multiple
	exclude={images.map((i) => i.mediaId)}
	onSelectMany={addImages}
/>

<ResourcePicker
	bind:open={collectionPickerOpen}
	title={m.shop_admin_collections()}
	items={manualCollections.map((c) => ({ id: c.id, title: c.title }))}
	selected={selectedCollections}
	confirmLabel={m.shop_prod_done()}
	onConfirm={(ids) => (selectedCollections = ids)}
/>
