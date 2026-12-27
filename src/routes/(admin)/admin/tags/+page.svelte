<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import TaxonomyIndex from '$lib/components/admin/TaxonomyIndex.svelte';

	let { data, form } = $props();
</script>

<svelte:head>
	<title>{m.cms_tags()} — {adminBrand()}</title>
</svelte:head>

<TaxonomyIndex
	items={data.items}
	canManage={data.canManage}
	{form}
	labels={{
		title: m.cms_tags(),
		help: m.cms_tags_help(),
		newLabel: m.cms_new_tag(),
		emptyText: m.cms_tags_empty(),
		deleteConfirm: m.cms_tag_delete_confirm()
	}}
/>
