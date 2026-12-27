<script lang="ts">
	import { goto, invalidate } from '$app/navigation';
	import { page } from '$app/state';
	import { onMount, untrack } from 'svelte';
	import { track } from '$lib/analytics/track';
	import { catalogItemId, satangToMajor, trackPixel } from '$lib/marketing/pixels';
	import { localePath } from '$lib/i18n';
	import * as m from '$lib/paraglide/messages';
	import { formatSatang, type Satang } from '$plugins/shop/money';
	import RecentlyViewed from '$lib/components/shop/RecentlyViewed.svelte';
	import ShopImage from '$lib/components/shop/ShopImage.svelte';
	import ReviewsSection from '$plugins/reviews/ReviewsSection.svelte';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const product = $derived(data.product);
	const localization = $derived(data.localization);

	// Bindable variant selector — updates ?variant= without page reload
	// via goto({ replaceState: true, noScroll: true }).
	let selectedId = $state<string>(product.selectedVariantId);

	// Gallery (0057): the server sends the ordered images, or the featured
	// image alone. Index into it; reset if the list shrinks.
	const gallery = $derived(product.images);
	let activeImage = $state(0);
	const activeImageIndex = $derived(activeImage < gallery.length ? activeImage : 0);
	const heroImage = $derived(gallery[activeImageIndex] ?? null);
	const selectedVariant = $derived(
		product.variants.find((v) => v.id === selectedId) ?? product.variants[0],
	);
	// v5.1 SF-08: a pre-order / made-to-order variant is buyable at zero
	// stock; only a variant that is neither is sold out.
	const buyable = (v: { available: number; sellsWithoutStock?: boolean }) =>
		v.available > 0 || Boolean(v.sellsWithoutStock);
	const selectedBuyable = $derived(selectedVariant ? buyable(selectedVariant) : false);

	// v5.1 SF-15: on phones a bar with the price and Add to cart sticks
	// to the bottom once the page's own button scrolls out of view.
	let buyButton = $state<HTMLElement | null>(null);
	let buyButtonVisible = $state(true);
	$effect(() => {
		const el = buyButton;
		if (!el || typeof IntersectionObserver === 'undefined') return;
		const io = new IntersectionObserver(([entry]) => {
			buyButtonVisible = entry.isIntersecting || entry.boundingClientRect.top > window.innerHeight;
		});
		io.observe(el);
		return () => io.disconnect();
	});
	const priceLocale = $derived(data.locale === 'th' ? 'th' : 'en');

	function onSelectVariant(id: string) {
		selectedId = id;
		const variant = product.variants.find((v) => v.id === id);
		if (!variant?.sku) return;
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local throwaway used only to build a query string for goto(); never held as reactive state, so SvelteURLSearchParams buys nothing.
		const params = new URLSearchParams(page.url.searchParams);
		params.set('variant', variant.sku);
		goto(`?${params}`, { replaceState: true, noScroll: true, keepFocus: true });
	}

	// Fire product_view once on mount. Tagged with the canonical
	// product id so the per-product dashboard's queries (which key
	// on the same id) actually find these rows.
	//
	// v3.4 federation: if the visitor arrived from an article page
	// (document.referrer matches /[locale]/blog/<slug> OR
	// /[locale]/articles/<slug>), stash the article slug in
	// sessionStorage so the downstream `purchase` event can attribute
	// this order to that article. product_view itself doesn't carry
	// attributedArticleId (dashboard queries filter on `purchase`
	// events); the sessionStorage stash is picked up server-side at
	// checkout-start via a form-posted hidden field (defer to a
	// follow-up sub-PR — this is the client-side half).
	onMount(() => {
		if (!selectedVariant) return;
		track('product_view', {
			productId: product.id,
			variantId: selectedVariant.id,
			priceSatang: selectedVariant.priceSatang,
		});
		// Consent-gated pixels (no-op without consent).
		trackPixel('view_item', pixelPayload(selectedVariant));
		try {
			const referrer = document.referrer;
			if (!referrer) return;
			const url = new URL(referrer);
			if (url.origin !== window.location.origin) return;
			const match = url.pathname.match(
				/^\/[a-z]{2}\/(?:articles|blog)\/([a-z0-9-]+)\/?$/,
			);
			if (match?.[1]) {
				sessionStorage.setItem('khaopad_shop_attributed_slug', match[1]);
			}
		} catch {
			// sessionStorage disabled (private mode etc.) — skip
		}
	});

	// ─── Add to cart ────────────────────────────────────────────────
	// POSTs the selected variant to /api/shop/cart, which is same-origin
	// guarded and handles session creation. Previously the page had no
	// way to add anything: cart and checkout existed and worked, but
	// nothing on the product page was wired to them, and a footer note
	// still promised the feature for a release that had long since gone
	// out — so the shop could not take an order at all.
	let adding = $state(false);
	let addError = $state<string | null>(null);
	let added = $state(false);

	// ─── Back-in-stock capture (v3.17 D4) ───────────────────────────
	// Small form under the sold-out badge; POSTs (variantId, email,
	// locale) to /api/shop/back-in-stock. Dedupe is server-side
	// (UNIQUE (variant_id, email)) so double-submits stay silent.
	let bisEmail = $state('');
	let bisBusy = $state(false);
	let bisDone = $state(false);
	let bisNeedsConfirm = $state(false);
	let bisError = $state<string | null>(null);

	// SvelteKit reuses this component when navigating from one product to
	// another (e.g. "You may also like"), so per-product state must reset
	// when the product changes, and selection must follow the new URL's
	// ?variant (the server resolves it into selectedVariantId).
	$effect(() => {
		const next = product.selectedVariantId;
		void product.id;
		untrack(() => {
			selectedId = next;
			adding = false;
			added = false;
			addError = null;
			bisEmail = '';
			bisBusy = false;
			bisDone = false;
			bisNeedsConfirm = false;
			bisError = null;
		});
	});

	async function subscribeBackInStock(event: Event) {
		event.preventDefault();
		if (!selectedVariant || bisBusy) return;
		if (!bisEmail.trim() || !bisEmail.includes('@')) {
			bisError = m.shop_bis_error();
			return;
		}
		bisBusy = true;
		bisError = null;
		try {
			const res = await fetch('/api/shop/back-in-stock', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({
					variantId: selectedVariant.id,
					email: bisEmail.trim(),
					locale: data.locale
				})
			});
			if (!res.ok) {
				bisError = res.status === 429 ? m.shop_err_rate_limited() : m.shop_bis_error();
				return;
			}
			const out = (await res.json().catch(() => ({}))) as { confirmationRequired?: boolean };
			bisNeedsConfirm = out.confirmationRequired === true;
			bisDone = true;
		} catch {
			bisError = m.shop_bis_error();
		} finally {
			bisBusy = false;
		}
	}

	function pixelPayload(v: { id: string; sku?: string | null; priceSatang: number }) {
		const price = satangToMajor(v.priceSatang);
		return {
			currency: 'THB',
			value: price,
			items: [{ id: catalogItemId(v), name: localization.title, price, quantity: 1 }],
		};
	}

	async function addToCart() {
		if (!selectedVariant || adding) return;
		adding = true;
		addError = null;
		added = false;
		try {
			const res = await fetch('/api/shop/cart', {
				method: 'POST',
				headers: { 'Content-Type': 'application/json' },
				body: JSON.stringify({ variantId: selectedVariant.id, quantity: 1 })
			});
			if (!res.ok) {
				// Surface the server's reason (out of stock, unknown variant)
				// rather than a generic failure — the customer can act on it.
				const body = (await res.json().catch(() => null)) as {
					code?: string;
					available?: number;
					message?: string;
				} | null;
				// Out of stock (#215): the server counts what's already in the
				// cart, so say how many are left in the customer's language.
				if (body?.code === 'OUT_OF_STOCK') {
					addError =
						(body.available ?? 0) > 0
							? m.shop_only_n_in_stock({ count: body.available ?? 0 })
							: m.shop_sold_out();
					return;
				}
				addError =
					(body && typeof body === 'object' && 'message' in body
						? String(body.message)
						: null) ?? m.shop_err_add_to_cart();
				return;
			}
			added = true;
			trackPixel('add_to_cart', pixelPayload(selectedVariant));
			// Refresh the layout's cart badge — the layout load `depends`
			// on this key, so the header count updates without a reload.
			await invalidate('/api/shop/cart');
		} catch {
			addError = m.shop_err_network_retry();
		} finally {
			adding = false;
		}
	}
</script>

<!-- SEO is rendered by the layout via page.data.seo. Only the Product
     JSON-LD is injected inline — schema.org rich results validation. -->
<svelte:head>
	<!-- Closing tag split — see the note in collections/[slug]. A literal
	     `</script>` inside a template string terminates this component's
	     script block as far as the parser is concerned. -->
	<!-- eslint-disable-next-line svelte/no-at-html-tags -- trusted: server-built JSON-LD, `<` escaped in jsonld.ts -->
	{@html '<script type="application/ld+json">' + data.jsonLd + '<' + '/script>'}
</svelte:head>

<article class="mx-auto max-w-6xl px-4 pt-8 pb-24 sm:px-6 sm:pt-10 lg:pb-10">
	<!-- v5.1 SF-15: gallery left, buy box right from lg up, so Add to cart
	     sits above the fold on a desktop screen. Phones keep one column:
	     title, gallery, price, options, Add to cart, description. -->
	<div class="lg:grid lg:grid-cols-2 lg:items-start lg:gap-x-12">
	<header class="mb-6 space-y-2 lg:col-start-2 lg:row-start-1">
		<h1 class="text-3xl font-semibold tracking-tight">
			{localization.title}
		</h1>
		{#if product.vendor}
			<p class="text-sm text-muted-foreground">{m.shop_by_vendor({ vendor: product.vendor })}</p>
		{/if}
		<!-- LOW 18: the requested locale had no localization, so this page
		     is showing the English fallback. Understated by design — a
		     note, not a warning. -->
		{#if data.localizationFellBack}
			<p class="text-xs text-muted-foreground">{m.shop_locale_fallback_note()}</p>
		{/if}
	</header>

	{#if heroImage}
		<div class="mb-8 max-w-md space-y-3 lg:sticky lg:top-6 lg:col-start-1 lg:row-span-6 lg:row-start-1 lg:max-w-none">
			<!-- The LCP element: loaded eagerly with high fetch priority.
			     Keyed so switching images swaps the element, not just src. -->
			{#key heroImage.mediaId}
				<ShopImage
					mediaId={heroImage.mediaId}
					alt={heroImage.alt || localization.title}
					sizes="(min-width: 480px) 448px, 100vw"
					width={640}
					height={640}
					priority
					class="aspect-square w-full rounded-lg border border-border object-cover"
				/>
			{/key}
			{#if gallery.length > 1}
				<ul class="flex flex-wrap gap-2" aria-label={m.shop_gallery_label()}>
					{#each gallery as image, i (image.mediaId)}
						<li>
							<button
								type="button"
								onclick={() => (activeImage = i)}
								aria-pressed={i === activeImageIndex}
								aria-label={m.shop_gallery_show_image({ n: String(i + 1), total: String(gallery.length) })}
								class="block h-16 w-16 overflow-hidden rounded-md border-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {i ===
								activeImageIndex
									? 'border-foreground'
									: 'border-transparent hover:border-border'}"
							>
								<ShopImage
									mediaId={image.mediaId}
									alt=""
									sizes="64px"
									width={64}
									height={64}
									class="h-full w-full object-cover"
								/>
							</button>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	{/if}

	<div class="lg:col-start-2">
	<section class="mb-8 space-y-4">
		<div class="flex items-baseline gap-3">
			<span class="text-2xl font-semibold tabular-nums">
				{formatSatang(selectedVariant.priceSatang as Satang, data.locale === 'th' ? 'th' : 'en')}
			</span>
			{#if selectedVariant.compareAtSatang && selectedVariant.compareAtSatang > selectedVariant.priceSatang}
				<span class="text-sm text-muted-foreground line-through tabular-nums">
					{formatSatang(selectedVariant.compareAtSatang as Satang, data.locale === 'th' ? 'th' : 'en')}
				</span>
			{/if}
		</div>

		{#if selectedVariant.available > 0}
			<p class="text-sm text-green-800 dark:text-green-400">
				{selectedVariant.available > 10
					? m.shop_in_stock()
					: m.shop_only_n_left({ count: selectedVariant.available })}
			</p>
		{:else if selectedBuyable}
			<p class="text-sm text-muted-foreground" data-testid="preorder-note">
				{m.shop_preorder_note()}
			</p>
		{:else}
			<p class="text-sm text-destructive">{m.shop_sold_out()}</p>
			<!-- ─── Back-in-stock capture (v3.17 D4) ───────────────
			     Only rendered for the sold-out variant. Keyed on the
			     variant so switching variants resets the done state. -->
			{#key selectedVariant.id}
				<div class="max-w-sm rounded-md border border-border p-3">
					{#if bisDone}
						<p class="text-sm text-green-800 dark:text-green-400">
							{bisNeedsConfirm ? m.shop_bis_check_email() : m.shop_bis_success()}
						</p>
					{:else}
						<p class="mb-2 text-sm font-medium">{m.shop_bis_title()}</p>
						<form onsubmit={subscribeBackInStock} class="flex gap-2">
							<input
								type="email"
								bind:value={bisEmail}
								placeholder={m.shop_bis_email_placeholder()}
								required
								autocomplete="email"
								class="h-11 w-full rounded-md border border-input bg-background px-3 text-base sm:h-9 sm:text-sm"
							/>
							<button
								type="submit"
								disabled={bisBusy}
								class="h-11 shrink-0 rounded-md sm:h-9 bg-primary px-3 text-sm font-medium text-primary-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:opacity-50"
							>
								{m.shop_bis_submit()}
							</button>
						</form>
						{#if bisError}
							<p class="mt-2 text-sm text-destructive">{bisError}</p>
						{/if}
					{/if}
				</div>
			{/key}
		{/if}
	</section>

	<!-- ─── Bundle contents (#165) ─────────────────────────────
	     Only rendered for a bundle variant. The prices shown here are
	     the components' own; the BUNDLE's price above is what the
	     customer pays and is never derived from these. The
	     "bought separately" line is a saving claim, not a total. -->
	{#if selectedVariant.bundleComponents && selectedVariant.bundleComponents.length > 0}
		<section class="mb-8 space-y-3 rounded-lg border border-border p-4">
			<h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
				{m.shop_bundle_contents()}
			</h2>
			<ul class="space-y-2">
				{#each selectedVariant.bundleComponents as component (component.variantId)}
					<li class="flex items-baseline justify-between gap-3 text-sm">
						<span class:text-muted-foreground={!component.inStock}>
							{m.shop_bundle_contains_qty({
								quantity: component.quantity,
								title: component.title
							})}
							{#if component.variantTitle}
								<span class="text-muted-foreground">({component.variantTitle})</span>
							{/if}
						</span>
						{#if !component.inStock}
							<span class="shrink-0 text-xs text-destructive">
								{m.shop_bundle_component_sold_out()}
							</span>
						{/if}
					</li>
				{/each}
			</ul>
			{#if selectedVariant.bundleComponentValueSatang && selectedVariant.bundleComponentValueSatang > selectedVariant.priceSatang}
				<p class="text-xs text-muted-foreground">
					{m.shop_bundle_separately({
						amount: formatSatang(
							selectedVariant.bundleComponentValueSatang as Satang,
							data.locale === 'th' ? 'th' : 'en'
						)
					})}
				</p>
			{/if}
			{#if selectedVariant.available === 0}
				<p class="text-xs text-destructive">{m.shop_bundle_sold_out_note()}</p>
			{/if}
		</section>
	{/if}

	{#if product.variants.length > 1}
		<section class="mb-8 space-y-2">
			<h2 class="text-sm font-semibold uppercase tracking-wider text-muted-foreground">
				{m.shop_select_variant()}
			</h2>
			<div class="flex flex-wrap gap-2">
				{#each product.variants as variant (variant.id)}
					<button
						type="button"
						onclick={() => onSelectVariant(variant.id)}
						class="min-h-11 rounded-md border px-3 py-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 sm:min-h-0 {selectedId ===
						variant.id
							? 'border-primary bg-primary text-primary-foreground'
							: 'border-input hover:bg-muted'} {!buyable(variant)
							? 'opacity-60 line-through'
							: ''}"
						aria-pressed={selectedId === variant.id}
					>
						{variant.titleCached || 'Default'}
						{#if !buyable(variant)}
							<span class="sr-only">{m.shop_variant_sold_out_sr()}</span>
						{/if}
					</button>
				{/each}
			</div>
		</section>
	{/if}

	<div class="mb-8">
		<div class="flex flex-wrap items-center gap-3">
			<button
				bind:this={buyButton}
				type="button"
				onclick={addToCart}
				disabled={adding || !selectedVariant || !selectedBuyable}
				class="h-11 w-full rounded-md bg-primary px-6 text-sm font-medium text-primary-foreground disabled:opacity-50 sm:w-auto"
			>
				{adding
					? m.shop_adding()
					: !selectedBuyable
						? m.shop_sold_out()
						: selectedVariant.available > 0
							? m.shop_add_to_cart()
							: m.shop_preorder_add()}
			</button>
			{#if added}
				<a href={localePath(data.locale, '/cart')} class="text-sm underline">
					{m.shop_view_cart()}
				</a>
			{/if}
		</div>
		<!-- Announced to screen readers: the add result has no other cue. -->
		<p role="status" aria-live="polite" class="mt-3 text-sm {addError ? 'text-destructive' : 'sr-only'}">
			{addError ?? (added ? m.shop_added_to_cart_sr() : '')}
		</p>
	</div>
	{#if data.descriptionHtml}
		<section class="prose prose-sm max-w-none dark:prose-invert">
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- admin-authored markdown rendered server-side by renderMarkdown ($lib/markdown), which reduces raw HTML to an allowlist. -->
			{@html data.descriptionHtml}
		</section>
	{/if}

	</div>
	</div>

	<!-- Phones: sticky price + Add to cart once the button above is out of view. -->
	{#if selectedVariant && selectedBuyable && !buyButtonVisible}
		<div
			class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-background/95 px-4 py-3 backdrop-blur lg:hidden"
			data-testid="sticky-add-to-cart"
		>
			<div class="mx-auto flex max-w-3xl items-center gap-3">
				<div class="min-w-0 flex-1">
					<div class="truncate text-sm font-medium">{localization.title}</div>
					<div class="text-sm tabular-nums text-muted-foreground">
						{formatSatang(selectedVariant.priceSatang as Satang, priceLocale)}
					</div>
				</div>
				<button
					type="button"
					onclick={addToCart}
					disabled={adding}
					class="h-11 shrink-0 rounded-md bg-primary px-5 text-sm font-medium text-primary-foreground disabled:opacity-50"
				>
					{adding ? m.shop_adding() : added ? m.shop_added_short() : m.shop_add_to_cart()}
				</button>
			</div>
		</div>
	{/if}

	<!-- ─── You may also like (#160 A5) ─────────────────────────
	     Server-ranked: order co-occurrence → same collection →
	     catalog affinity. Renders nothing (no header) when empty. -->
	{#if data.related.length > 0}
		<section aria-labelledby="related-products-heading" class="mt-12 border-t border-border pt-8">
			<h2
				id="related-products-heading"
				class="mb-4 text-sm font-semibold uppercase tracking-wider text-muted-foreground"
			>
				{m.shop_related_title()}
			</h2>
			<ul class="grid grid-cols-2 gap-4 sm:grid-cols-4">
				{#each data.related as item (item.id)}
					<li>
						<!-- TODO: swap to shop/ProductCard once merged -->
						<a
							href={localePath(data.locale, `/products/${item.slug}`)}
							class="block rounded-lg border border-border p-3 transition-colors hover:bg-muted"
						>
							{#if item.mediaId}
								<img
									src={`/api/media/${item.mediaId}`}
									alt=""
									width="160"
									height="160"
									loading="lazy"
									class="mb-2 aspect-square w-full rounded-md border border-border object-cover"
								/>
							{/if}
							<div class="line-clamp-2 text-sm font-medium">{item.title}</div>
							{#if item.priceFromSatang != null}
								<div class="mt-0.5 text-xs tabular-nums text-muted-foreground">
									{formatSatang(item.priceFromSatang as Satang, data.locale === 'th' ? 'th' : 'en')}
								</div>
							{/if}
						</a>
					</li>
				{/each}
			</ul>
		</section>
	{/if}

	<!-- ─── Customer reviews (#160 D2) ──────────────────────────
	     Approved only; submission form posts to /api/reviews with the
	     shared honeypot + rate-limit floor. Owned by plugin-reviews. -->
	<ReviewsSection
		locale={data.locale}
		productId={product.id}
		average={data.reviews.average}
		count={data.reviews.count}
		items={data.reviews.items}
	/>

	<!-- ─── Recently viewed (#160 A6) ───────────────────────────
	     Client-only localStorage strip; records this product on mount
	     but never shows it. Keyed so remounting on product navigation
	     re-runs the capture for the new product. -->
	{#key product.id}
		<RecentlyViewed
			locale={data.locale}
			current={{
				id: product.id,
				slug: product.slug,
				title: localization.title,
				price: selectedVariant?.priceSatang ?? null,
				image: product.featuredMediaId ?? null,
				locale: data.locale,
			}}
		/>
	{/key}
</article>
