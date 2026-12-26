<script lang="ts">
	import { resolve } from '$app/paths';
	import { enhance } from '$app/forms';
	import { Button } from '$lib/components/ui';
	import {
		Badge,
		Banner,
		Card,
		CheckboxRow,
		DataTable,
		FormField,
		List,
		ListRow,
		Page,
		Select,
		Stack,
		TextInput,
		type Column
	} from '$lib/components/admin/kit';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import type { ActionData, PageData } from './$types';

	let { data, form }: { data: PageData; form: ActionData } = $props();

	let createOpen = $state(false);

	type Collection = PageData['collections'][number];

	const columns: Column<Collection>[] = [
		{ key: 'title', header: m.shop_admin_col_title(), cell: titleCell },
		{ key: 'slug', header: m.shop_admin_col_slug(), cell: slugCell },
		{ key: 'status', header: m.cms_filter_status(), cell: statusCell },
		{
			key: 'productCount',
			header: m.shop_admin_col_products(),
			align: 'right',
			numeric: true,
			cell: productCountCell
		}
	];
</script>

<!-- Both the title and the count open the collection: before the [id]
     route existed the index was a dead end, and a count is exactly the
     thing you click to see what is behind it. -->
{#snippet titleCell(c: Collection)}
	<a
		href={resolve('/(admin)/admin/shop/collections/[id]', { id: c.id })}
		class="-my-2 inline-flex min-h-9 items-center rounded-sm font-medium hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
	>
		{c.title || m.shop_admin_untitled()}
	</a>
{/snippet}

{#snippet productCountCell(c: Collection)}
	<a
		href={resolve('/(admin)/admin/shop/collections/[id]', { id: c.id })}
		class="-my-2 inline-flex min-h-9 min-w-9 items-center justify-end rounded-sm tabular-nums hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
	>
		{c.productCount}
	</a>
{/snippet}

{#snippet slugCell(c: Collection)}
	<span class="type-help ink-subdued font-mono">{c.slug}</span>
{/snippet}

{#snippet statusCell(c: Collection)}
	<Badge domain="product" status={c.status} />
{/snippet}

{#snippet emptyState()}
	<!-- The New button lives in the page header, far from where
	     the eye lands on an empty table — so the empty state
	     carries its own CTA. -->
	<div class="space-y-3 py-2">
		<p class="type-body ink-subdued">{m.shop_admin_no_collections()}</p>
		{#if !createOpen}
			<Button size="sm" onclick={() => (createOpen = true)}>
				{m.shop_admin_new_collection()}
			</Button>
		{/if}
	</div>
{/snippet}

<svelte:head><title>{m.shop_admin_collections()} — {adminBrand()}</title></svelte:head>

<Page
	title={m.shop_admin_collections()}
	description={m.shop_admin_collections_desc()}
	width="wide"
	primaryAction={createOpen
		? undefined
		: { label: m.shop_admin_new_collection(), onSelect: () => (createOpen = true) }}
>
	<Stack gap="section">
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{:else if form?.success}
			<Banner tone="success">{m.shop_admin_collection_created()}</Banner>
		{/if}

		{#if createOpen}
			<form
				method="POST"
				action="?/create"
				use:enhance={() => async ({ update }) => {
					await update();
					createOpen = false;
				}}
			>
				<Card title={m.shop_admin_new_collection()}>
					<Stack>
						<div class="grid gap-[var(--admin-space-stack)] sm:grid-cols-2">
							<FormField
								label={m.shop_admin_title_en()}
								help={m.shop_admin_title_en_help()}
								id="titleEn"
								required
							>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										aria-describedby={a.describedBy}
										name="titleEn"
										required
										value={form?.values?.titleEn ?? ''}
									/>
								{/snippet}
							</FormField>
							<FormField label={m.shop_admin_title_th()} id="titleTh">
								{#snippet control(a)}
									<TextInput id={a.id} name="titleTh" value={form?.values?.titleTh ?? ''} />
								{/snippet}
							</FormField>
							<FormField label={m.shop_admin_slug()} id="slug" optional>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										name="slug"
										class="font-mono"
										placeholder={m.shop_admin_slug_placeholder()}
										value={form?.values?.slug ?? ''}
									/>
								{/snippet}
							</FormField>
							<FormField label={m.cms_filter_status()} id="status">
								{#snippet control(a)}
									<Select id={a.id} name="status">
										<option value="draft">{m.status_draft()}</option>
										<option value="active">{m.shop_admin_status_active()}</option>
									</Select>
								{/snippet}
							</FormField>
						</div>

						{#if data.products.length > 0}
							<fieldset>
								<legend class="type-label">{m.shop_admin_col_products()}</legend>
								<p class="type-help ink-subdued mb-2">{m.shop_admin_products_optional_help()}</p>
								<div class="max-h-72 overflow-y-auto px-2">
									{#each data.products as p (p.id)}
										<CheckboxRow name="productIds" value={p.id} label={p.title || p.slug} />
									{/each}
								</div>
							</fieldset>
						{:else}
							<p class="type-help ink-subdued">{m.shop_admin_no_products_for_collection()}</p>
						{/if}

						<div class="flex flex-wrap justify-end gap-2">
							<Button type="button" variant="outline" onclick={() => (createOpen = false)}>
								{m.shop_admin_cancel()}
							</Button>
							<Button type="submit">{m.shop_admin_create_collection()}</Button>
						</div>
					</Stack>
				</Card>
			</form>
		{/if}

		<!-- Desktop: the table. Phones: one row per collection, the whole
		     row a link, so a long Thai name gets the full width instead of
		     wrapping into a narrow column beside the slug. -->
		<div class="hidden md:block">
			<DataTable {columns} rows={data.collections} getKey={(c) => c.id} empty={emptyState} />
		</div>
		<div class="md:hidden">
			{#if data.collections.length === 0}
				<Card>{@render emptyState()}</Card>
			{:else}
				<Card flush>
					<List label={m.shop_admin_collections()}>
						{#each data.collections as c (c.id)}
							<ListRow
								href={resolve('/(admin)/admin/shop/collections/[id]', { id: c.id })}
								title={c.title || m.shop_admin_untitled()}
								meta={m.shop_admin_collection_product_count({ count: String(c.productCount) })}
							>
								{#snippet trailing()}
									<Badge domain="product" status={c.status} />
								{/snippet}
							</ListRow>
						{/each}
					</List>
				</Card>
			{/if}
		</div>
	</Stack>
</Page>
