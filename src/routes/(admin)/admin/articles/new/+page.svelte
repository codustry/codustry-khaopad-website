<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import ArticleForm from '../ArticleForm.svelte';
	import { Page } from '$lib/components/admin';
	let { data, form } = $props();

	const FORM_ID = 'article-form';
	let saving = $state(false);
	// Follows the status select: Save draft / Publish / Schedule.
	let submitLabel = $state(m.cms_save_draft());
</script>

<svelte:head>
	<title>{m.cms_new_article()} — {adminBrand()}</title>
</svelte:head>

<!--
	A new record always has a visible commit button: the header's primary
	action and the always-on SaveBar submit the same form.
-->
<Page
	width="default"
	title={m.cms_new_article()}
	backHref={resolve('/(admin)/admin/articles')}
	backLabel={m.cms_articles()}
	primaryAction={{
		label: submitLabel,
		form: FORM_ID,
		loading: saving,
		loadingLabel: m.admin_saving(),
	}}
>
	<ArticleForm
		id={FORM_ID}
		bind:saving
		bind:resolvedSubmitLabel={submitLabel}
		formState={form}
		categories={data.categories}
		tags={data.tags}
	/>
</Page>
