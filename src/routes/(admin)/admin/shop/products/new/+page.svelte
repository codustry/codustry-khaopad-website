<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import ProductForm, { type ProductFormState } from '../ProductForm.svelte';
	import type { PageData } from './$types';

	let { data, form }: { data: PageData; form: ProductFormState } = $props();
</script>

<svelte:head>
	<title>{m.shop_admin_new_product()} — {m.cms_app_name()}</title>
</svelte:head>

<!--
	Single-pass create: options, every variant with its price, SKU,
	image and opening stock, media, collections and tags in one submit.
-->
<ProductForm
	mode="new"
	collections={data.collections}
	vendors={data.vendors}
	productTypes={data.productTypes}
	formState={form}
/>
