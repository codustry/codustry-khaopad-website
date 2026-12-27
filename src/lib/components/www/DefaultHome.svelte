<script lang="ts">
	/**
	 * Default homepage content — Step 6 of the theme/engine split (#174).
	 *
	 * Extracted verbatim from `(www)/[locale]/+page.svelte` so a deployment
	 * can replace the whole page body via `setChrome({ home })` without
	 * forking the route. The route, its load (operator-configurable hero
	 * copy), and SEO stay engine-owned; this file is only the demo's markup.
	 *
	 * The homepage was the project's second-worst merge conflict: 23 lines
	 * upstream against 592 in a real fork, same file, every release. A
	 * deployment's home is a bespoke marketing page — it belongs in a
	 * component the deployment owns, at a path upstream never writes to.
	 *
	 * v5.1 SF-06/SF-07: no engine tagline on a configured site, and the
	 * page shows collections, new products and articles below the hero.
	 */
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { localePath, toLocale } from '$lib/i18n';
	import { formatDate } from '$lib/i18n/format';
	import ProductCard from '$lib/components/shop/ProductCard.svelte';
	import ShopImage from '$lib/components/shop/ShopImage.svelte';
	import { ArrowRight } from '@lucide/svelte';
	import type { HomePageProps } from '$lib/components/www/chrome';

	let { data }: HomePageProps = $props();
	const locale = $derived.by(() => toLocale(data.locale));
	const configuredSiteName = $derived.by(() => {
		const name = (page.data.siteSettings as { siteName?: unknown } | null | undefined)?.siteName;
		return typeof name === 'string' && name.trim() ? name.trim() : null;
	});
	// The engine tagline is only for an unconfigured install.
	const subtitle = $derived(
		data.hero?.subtitle ?? (configuredSiteName ? null : m.site_description()),
	);
	const featured = $derived(data.featured);
	// Layout data: false while the optional shop plugin is off (its routes 404).
	const hasShop = $derived(page.data.hasShop !== false);
</script>

<!-- Hero copy is operator-configurable per locale (v3.17 D6, Settings →
     Design); Paraglide strings remain the zero-config default. -->
<section class="container mx-auto px-4 py-12 text-center sm:py-16">
	<h1 class="mb-4 text-3xl font-bold text-balance sm:text-4xl">
		{data.hero?.title ?? configuredSiteName ?? m.site_name()}
	</h1>
	{#if subtitle}
		<p class="mb-8 text-lg text-muted-foreground text-balance sm:text-xl">{subtitle}</p>
	{/if}
	<div class="flex flex-wrap justify-center gap-4">
		<!-- Shop is the primary CTA on a commerce site; the hero used to
		     offer Blog alone, leaving no path from the home page into the
		     catalog at all. Not on a site whose shop plugin is off. -->
		{#if hasShop}
			<a
				href={localePath(locale, '/products')}
				class="inline-flex min-h-11 items-center rounded-lg bg-primary px-6 py-3 text-primary-foreground hover:opacity-90"
			>
				{m.home_cta_shop()}
			</a>
		{/if}
		<a
			href={localePath(locale, '/blog')}
			class="inline-flex min-h-11 items-center rounded-lg border border-border px-6 py-3 hover:bg-muted"
		>
			{m.nav_blog()}
		</a>
	</div>
</section>

{#if featured && featured.collections.length > 0}
	<section class="container mx-auto px-4 pb-12" aria-labelledby="home-collections">
		<div class="mb-4 flex items-baseline justify-between gap-4">
			<h2 id="home-collections" class="text-xl font-semibold sm:text-2xl">
				{m.home_section_collections()}
			</h2>
			<a
				href={localePath(locale, '/collections')}
				class="inline-flex min-h-11 items-center gap-1 text-sm text-primary hover:underline"
			>
				{m.home_see_all()}
				<ArrowRight class="h-4 w-4" aria-hidden="true" />
			</a>
		</div>
		<ul class="grid grid-cols-2 gap-4 md:grid-cols-4">
			{#each featured.collections as c (c.slug)}
				<li>
					<a
						href={localePath(locale, `/collections/${c.slug}`)}
						class="group block overflow-hidden rounded-lg border border-border hover:shadow-md"
					>
						<div class="aspect-[4/3] bg-muted">
							{#if c.featuredMediaId}
								<ShopImage
									mediaId={c.featuredMediaId}
									alt=""
									sizes="(min-width: 768px) 25vw, 50vw"
									width={320}
									height={240}
									class="h-full w-full object-cover"
								/>
							{/if}
						</div>
						<div class="p-3">
							<div class="font-medium">{c.title}</div>
							<div class="text-xs text-muted-foreground">
								{m.shop_browse_products_count({ count: String(c.productCount) })}
							</div>
						</div>
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/if}

{#if featured && featured.products.length > 0}
	<section class="container mx-auto px-4 pb-12" aria-labelledby="home-products">
		<div class="mb-4 flex items-baseline justify-between gap-4">
			<h2 id="home-products" class="text-xl font-semibold sm:text-2xl">
				{m.home_section_new_products()}
			</h2>
			<a
				href={localePath(locale, '/products')}
				class="inline-flex min-h-11 items-center gap-1 text-sm text-primary hover:underline"
			>
				{m.home_see_all()}
				<ArrowRight class="h-4 w-4" aria-hidden="true" />
			</a>
		</div>
		<div class="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-4">
			{#each featured.products as product (product.id)}
				<ProductCard {product} {locale} />
			{/each}
		</div>
	</section>
{/if}

{#if featured && featured.articles.length > 0}
	<section class="container mx-auto px-4 pb-16" aria-labelledby="home-articles">
		<div class="mb-4 flex items-baseline justify-between gap-4">
			<h2 id="home-articles" class="text-xl font-semibold sm:text-2xl">
				{m.home_section_articles()}
			</h2>
			<a
				href={localePath(locale, '/blog')}
				class="inline-flex min-h-11 items-center gap-1 text-sm text-primary hover:underline"
			>
				{m.home_see_all()}
				<ArrowRight class="h-4 w-4" aria-hidden="true" />
			</a>
		</div>
		<ul class="grid gap-6 md:grid-cols-3">
			{#each featured.articles as a (a.slug)}
				<li>
					<a href={localePath(locale, `/blog/${a.slug}`)} class="group block">
						{#if a.coverMediaId}
							<div class="mb-3 aspect-[16/9] overflow-hidden rounded-lg border border-border bg-muted">
								<ShopImage
									mediaId={a.coverMediaId}
									alt=""
									sizes="(min-width: 768px) 33vw, 100vw"
									width={640}
									height={360}
									class="h-full w-full object-cover"
								/>
							</div>
						{/if}
						<h3 class="font-semibold group-hover:underline">{a.title}</h3>
						{#if a.publishedAt}
							<p class="mt-1 text-xs text-muted-foreground">{formatDate(a.publishedAt, locale)}</p>
						{/if}
						{#if a.excerpt}
							<p class="mt-2 line-clamp-3 text-sm text-muted-foreground">{a.excerpt}</p>
						{/if}
					</a>
				</li>
			{/each}
		</ul>
	</section>
{/if}
