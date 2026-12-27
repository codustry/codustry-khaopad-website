<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { Button } from '$lib/components/ui';
	import { Page, IndexTable, Badge, EmptyState } from '$lib/components/admin/kit';
	import type { Column } from '$lib/components/admin';
	import type { FormRecord } from '$lib/server/content/types';

	let { data }: { data: { forms: FormRecord[] } } = $props();

	const fieldCount = (n: number) =>
		n === 1
			? m.admin_forms_field_count_one({ count: String(n) })
			: m.admin_forms_field_count_other({ count: String(n) });

	const columns: Column<FormRecord>[] = [
		{ key: 'label', header: m.cms_forms_col_label(), cell: labelCell },
		{ key: 'status', header: m.col_status(), cell: statusCell },
		{ key: 'fields', header: m.cms_forms_col_fields(), cell: fieldsCell },
		{ key: 'endpoint', header: m.cms_forms_col_endpoint(), cell: endpointCell, mobile: 'hidden' }
	];
</script>

{#snippet labelCell(f: FormRecord)}
	<span class="block">{f.label}</span>
{/snippet}

{#snippet endpointCell(f: FormRecord)}
	<span class="type-help ink-subdued font-mono">/api/forms/{f.key}</span>
{/snippet}

{#snippet fieldsCell(f: FormRecord)}
	<span class="type-help ink-subdued">{fieldCount(f.fields.length)}</span>
{/snippet}

{#snippet statusCell(f: FormRecord)}
	<Badge
		status={f.enabled ? 'active' : 'archived'}
		label={f.enabled ? m.cms_forms_enabled() : m.cms_forms_disabled()}
		tone={f.enabled ? 'success' : 'neutral'}
	/>
{/snippet}

<svelte:head>
	<title>{m.cms_forms()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="wide"
	title={m.cms_forms()}
	description={m.cms_forms_help()}
	primaryAction={{ label: m.cms_forms_new(), href: resolve('/(admin)/admin/forms/new') }}
>
	<IndexTable
		caption={m.cms_forms()}
		{columns}
		rows={data.forms}
		getKey={(f) => f.id}
		rowHref={(f) => resolve('/(admin)/admin/forms/[id]', { id: f.id })}
		search={false}
	>
		{#snippet empty()}
			<EmptyState class="border-0" title={m.cms_forms()} description={m.cms_forms_empty()}>
				{#snippet action()}
					<Button href={resolve('/(admin)/admin/forms/new')}>{m.cms_forms_new()}</Button>
				{/snippet}
			</EmptyState>
		{/snippet}
	</IndexTable>
</Page>
