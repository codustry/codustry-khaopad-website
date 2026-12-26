<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import TaxonomyIndex from '$lib/components/admin/TaxonomyIndex.svelte';

	let { data, form } = $props();
</script>

<svelte:head>
	<title>{m.cms_categories()} — {m.cms_app_name()}</title>
</svelte:head>

<TaxonomyIndex
	items={data.items}
	canManage={data.canManage}
	withDescription
	{form}
	labels={{
		title: m.cms_categories(),
		help: m.cms_categories_help(),
		newLabel: m.cms_new_category(),
		emptyText: m.cms_categories_empty(),
		deleteConfirm: m.cms_category_delete_confirm()
	}}
/>
