<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Page } from '$lib/components/admin/kit';
	import FormEditor from '../FormEditor.svelte';

	let { form } = $props();
</script>

<svelte:head>
	<title>{m.cms_forms_new()} — {adminBrand()}</title>
</svelte:head>

<Page
	title={m.cms_forms_new()}
	width="narrow"
	backHref={resolve('/(admin)/admin/forms')}
	backLabel={m.cms_back_to_forms()}
>
	<FormEditor id="form-editor" formState={form} action="" saveLabel={m.cms_forms_create()} />
</Page>
