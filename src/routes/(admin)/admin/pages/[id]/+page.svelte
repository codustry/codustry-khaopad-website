<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { localizedTitle } from '$lib/i18n/localized-title';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Trash2 } from '@lucide/svelte';
	import { Page, StatusBadge, confirmAction, toast, type MenuAction } from '$lib/components/admin';
	import PageForm from '../PageForm.svelte';
	import type { PageRecord } from '$lib/server/content/types';

	let {
		data,
		form,
	}: {
		data: { page: PageRecord };
		form: { ok?: boolean; error?: string } | null;
	} = $props();

	const FORM_ID = 'page-form';
	let saving = $state(false);
	let deleteForm = $state<HTMLFormElement | null>(null);

	const title = $derived(localizedTitle(data.page.localizations, getLocale(), data.page.slug));

	async function deletePage() {
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: title }),
			body: m.admin_delete_cannot_undo(),
			confirmLabel: m.cms_delete(),
			tone: 'critical',
		});
		if (ok) deleteForm?.requestSubmit();
	}

	const secondaryActions = $derived<MenuAction[]>(
		data.page.status === 'published'
			? [
					{
						label: m.admin_view_on_site(),
						href: resolve('/(www)/[locale]/[...slug]', { locale: 'en', slug: data.page.slug }),
						external: true,
					},
				]
			: []
	);

	const moreActions = $derived<MenuAction[]>([
		{ label: m.cms_delete(), onSelect: deletePage, icon: Trash2, tone: 'critical' },
	]);
</script>

<svelte:head>
	<title>{m.cms_pages_edit()} — {adminBrand()}</title>
</svelte:head>

<!-- Delete posts to its own action; forms cannot nest inside the editor's form. -->
<form
	bind:this={deleteForm}
	method="POST"
	action="?/delete"
	class="hidden"
	use:enhance={() =>
		async ({ result, update }) => {
			await update();
			if (result.type === 'redirect') toast.success(m.admin_toast_deleted({ name: title }));
		}}
></form>

<Page
	width="default"
	{title}
	backHref={resolve('/(admin)/admin/pages')}
	backLabel={m.cms_pages()}
	primaryAction={{
		label: m.admin_save(),
		form: FORM_ID,
		loading: saving,
		loadingLabel: m.admin_saving(),
	}}
	{secondaryActions}
	{moreActions}
>
	{#snippet titleMeta()}
		<StatusBadge domain="content" status={data.page.status} />
	{/snippet}

	<PageForm
		id={FORM_ID}
		bind:saving
		existing={data.page}
		formState={form}
		action="?/save"
		submitLabel={m.admin_save()}
	/>
</Page>
