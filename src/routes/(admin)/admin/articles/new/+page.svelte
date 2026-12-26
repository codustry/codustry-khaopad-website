<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import ArticleForm from '../ArticleForm.svelte';
	import { Page } from '$lib/components/admin';
	let { data, form } = $props();

	const FORM_ID = 'article-form';
	let saving = $state(false);
</script>

<svelte:head>
	<title>{m.cms_new_article()} — {m.cms_app_name()}</title>
</svelte:head>

<!--
	A new record always has a visible commit button: the header's primary
	action and the always-on SaveBar submit the same form.
-->
<Page
	title={m.cms_new_article()}
	backHref={resolve('/(admin)/admin/articles')}
	backLabel={m.cms_articles()}
	primaryAction={{
		label: m.cms_save_draft(),
		form: FORM_ID,
		loading: saving,
		loadingLabel: m.admin_saving(),
	}}
>
	<ArticleForm
		id={FORM_ID}
		bind:saving
		formState={form}
		submitLabel={m.cms_save_draft()}
		categories={data.categories}
		tags={data.tags}
	/>
</Page>
