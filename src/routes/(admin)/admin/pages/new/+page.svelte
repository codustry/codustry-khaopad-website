<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Page } from '$lib/components/admin';
	import PageForm from '../PageForm.svelte';

	let { form } = $props();

	const FORM_ID = 'page-form';
	let saving = $state(false);
</script>

<svelte:head>
	<title>{m.cms_pages_new()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="default"
	title={m.cms_pages_new()}
	backHref={resolve('/(admin)/admin/pages')}
	backLabel={m.cms_pages()}
	primaryAction={{
		label: m.cms_save(),
		form: FORM_ID,
		loading: saving,
		loadingLabel: m.admin_saving(),
	}}
>
	<PageForm id={FORM_ID} bind:saving formState={form} action="" submitLabel={m.cms_save()} />
</Page>
