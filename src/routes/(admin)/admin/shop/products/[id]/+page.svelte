<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import ProductForm, { type ProductFormState } from '../ProductForm.svelte';
	import type { PageData } from './$types';

	let { data, form }: { data: PageData; form: ProductFormState } = $props();

	const enTitle = $derived(data.product.localizations['en']?.title ?? data.product.slug);
</script>

<svelte:head>
	<title>{enTitle} — {m.shop_admin_products()} — {m.cms_app_name()}</title>
</svelte:head>

<!--
	Keyed by id: moving to another product (record arrows, search) must
	re-seed the form rather than keep the previous product's edits.
-->
{#key data.product.id}
	<ProductForm
		mode="edit"
		product={data.product}
		collections={data.collections}
		collectionIds={data.collectionIds}
		vendors={data.vendors}
		productTypes={data.productTypes}
		bundleCandidates={data.bundleCandidates}
		stockOwner={data.stockOwner}
		formState={form}
	/>
{/key}
