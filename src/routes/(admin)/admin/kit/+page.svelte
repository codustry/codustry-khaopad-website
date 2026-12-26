<script lang="ts">
	/**
	 * The admin kit catalogue (see +page.server.ts for who can open it).
	 *
	 * Every kit component in its states, with Thai or English sample copy
	 * (`?sample=en`), at the current width or in a 375×812 phone frame
	 * (`?view=phone`, an iframe of this page, so the phone sizes are the
	 * real media-query sizes, not a scaled-down desktop).
	 *
	 * This page is itself built only from the kit and the `type-*` roles;
	 * the kit guard holds it to zero raw type classes.
	 */
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui';
	import PageHeader from '$lib/components/admin/PageHeader.svelte';
	import {
		Badge,
		Banner,
		Card,
		CheckboxRow,
		DataTable,
		DescriptionList,
		EmptyState,
		FormField,
		Inline,
		LinkAction,
		List,
		ListRow,
		Page,
		SaveBar,
		Section,
		Select,
		Stack,
		StatCard,
		SwitchRow,
		Textarea,
		TextInput,
		Toolbar,
		type Column
	} from '$lib/components/admin/kit';
	import { adminTitle } from '$lib/components/admin/admin-title';
	import { localeEndonym } from '$lib/i18n/admin-locale';
	import { SAMPLE, TYPE_ROLES } from './sample-copy';
	import type { PageData } from './$types';

	let { data }: { data: PageData } = $props();

	const s = $derived(SAMPLE[data.sample]);
	const href = (q: Record<string, string>) => {
		const p = new URLSearchParams({ sample: data.sample, view: data.view, ...q });
		return `${resolve('/(admin)/admin/kit')}?${p}`;
	};
	const frameSrc = $derived(`${resolve('/(admin)/admin/kit')}?sample=${data.sample}&frame=1`);

	type Order = { id: string; who: string; total: string; status: string };
	const columns = $derived<Column<Order>[]>([
		{ key: 'id', header: s.cols.order, cell: orderCell },
		{ key: 'who', header: s.cols.customer },
		{ key: 'status', header: s.cols.status, cell: statusCell },
		{ key: 'total', header: s.cols.total, align: 'right', numeric: true }
	]);
	const TONES = ['success', 'attention', 'warning', 'critical', 'neutral', 'info'] as const;

	let switchOn = $state(true);
	let dirty = $state(true);

	const SPACING = [
		['--admin-space-field', '6', m.admin_kit_use_field],
		['gap-2', '8', m.admin_kit_use_group],
		['--admin-space-stack', '16', m.admin_kit_use_stack],
		['--admin-space-card', '16 · 20 md', m.admin_kit_use_card],
		['--admin-space-section', '16 · 20 md', m.admin_kit_use_section]
	] as const;
	const PAGE_WIDTHS = [
		['width="narrow"', '672', m.admin_kit_use_page_narrow],
		['width="default"', '1000', m.admin_kit_use_page_default],
		['width="wide"', '1400', m.admin_kit_use_page_wide],
		['--admin-page-gutter', '16 · 24 md · 32 lg', m.admin_kit_use_page_gutter],
		['--admin-space-header', '20 · 24 md', m.admin_kit_use_page_header]
	] as const;
	const SIZES = [
		['--admin-control-h', '44 · 36 md', m.admin_kit_use_control],
		['--admin-row-h', '44 · 36 md', m.admin_kit_use_row],
		['--admin-radius-control', '8', m.admin_kit_use_radius_control],
		['--admin-radius-card', '12', m.admin_kit_use_radius_card]
	] as const;
</script>

{#snippet orderCell(row: Order)}
	<span class="type-medium font-mono">{row.id}</span>
{/snippet}
{#snippet statusCell(row: Order)}
	<Badge domain="payment" status={row.status} />
{/snippet}

<svelte:head>
	<title>{adminTitle(m.admin_kit_title())}</title>
</svelte:head>

{#snippet switcher()}
	<Inline gap="tight">
		<span class="type-help ink-subdued">{m.admin_kit_sample()}</span>
		<Button
			href={href({ sample: 'th' })}
			size="sm"
			variant={data.sample === 'th' ? 'default' : 'outline'}
			aria-current={data.sample === 'th' ? 'true' : undefined}>{localeEndonym('th')}</Button
		>
		<Button
			href={href({ sample: 'en' })}
			size="sm"
			variant={data.sample === 'en' ? 'default' : 'outline'}
			aria-current={data.sample === 'en' ? 'true' : undefined}>{localeEndonym('en')}</Button
		>
		<span class="type-help ink-subdued ml-2">{m.admin_kit_view()}</span>
		<Button
			href={href({ view: 'desktop' })}
			size="sm"
			variant={data.view === 'desktop' ? 'default' : 'outline'}
			aria-current={data.view === 'desktop' ? 'true' : undefined}>{m.admin_kit_view_desktop()}</Button
		>
		<Button
			href={href({ view: 'phone' })}
			size="sm"
			variant={data.view === 'phone' ? 'default' : 'outline'}
			aria-current={data.view === 'phone' ? 'true' : undefined}>{m.admin_kit_view_phone()}</Button
		>
	</Inline>
{/snippet}

<Page title={m.admin_kit_title()} description={m.admin_kit_intro()} width="wide">
	{#if !data.framed}
		<div class="mb-[var(--admin-space-section)]">{@render switcher()}</div>
	{/if}

	{#if data.view === 'phone' && !data.framed}
		<div class="flex justify-center">
			<iframe
				title={m.admin_kit_view_phone()}
				src={frameSrc}
				width="375"
				height="812"
				class="max-w-full rounded-[var(--admin-radius-card)] border border-border bg-background shadow-[var(--admin-shadow-overlay)]"
			></iframe>
		</div>
	{:else}
		<div lang={data.sample}>
			<Stack gap="section">
				<!-- ── Tokens ── -->
				<Card title={m.admin_kit_type_roles()} description="src/app.css · type-*">
					<Stack gap="tight">
						{#each TYPE_ROLES as [cls, role, spec] (cls)}
							<div class="grid gap-1 border-b border-border pb-2 last:border-b-0 md:grid-cols-[12rem_1fr] md:gap-4">
								<div>
									<code class="type-caption font-mono">{cls}</code>
									<div class="type-caption ink-subdued">{role()} · {spec}</div>
								</div>
								<p class={cls}>{cls === 'type-display' ? '฿12,480' : s.cardTitle}</p>
							</div>
						{/each}
					</Stack>
				</Card>

				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2 [&>*]:min-w-0">
					<Card title={m.admin_kit_spacing()} description="--admin-space-*">
						<Stack gap="tight">
							{#each SPACING as [token, px, use] (token)}
								<Inline gap="loose" wrap={false}>
									<code class="type-caption w-44 shrink-0 font-mono">{token}</code>
									<span class="type-help w-16 shrink-0 tabular-nums">{px}</span>
									<span class="type-help ink-subdued min-w-0">{use()}</span>
								</Inline>
							{/each}
						</Stack>
					</Card>
					<Card title={m.admin_kit_sizes()} description="--admin-control-h · --admin-row-h · --admin-radius-*">
						<Stack gap="tight">
							{#each SIZES as [token, px, use] (token)}
								<Inline gap="loose" wrap={false}>
									<code class="type-caption w-44 shrink-0 font-mono">{token}</code>
									<span class="type-help w-16 shrink-0 tabular-nums">{px}</span>
									<span class="type-help ink-subdued min-w-0">{use()}</span>
								</Inline>
							{/each}
							<Inline gap="loose">
								<span class="type-body">ink</span>
								<span class="type-body ink-subdued">ink-subdued</span>
								<span class="type-body ink-critical">ink-critical</span>
								<span class="type-body ink-success">ink-success</span>
							</Inline>
						</Stack>
					</Card>
				</div>

				<!-- ── Page ── -->
				<Card title={m.admin_kit_page()} description={m.admin_kit_page_desc({ components: 'Page · PageHeader' })}>
					<div class="rounded-[var(--admin-radius-control)] border border-dashed border-border p-[var(--admin-space-card)]">
						<PageHeader title={s.pageTitle} description={s.pageDescription} backHref="#" backLabel={s.pageTitle} class="mb-0 lg:mb-0">
							{#snippet titleMeta()}<Badge status="active" tone="success" label={s.badges[0]} />{/snippet}
							{#snippet actions()}
								<Button variant="outline">{s.discard}</Button>
								<Button>{s.save}</Button>
							{/snippet}
						</PageHeader>
					</div>
				</Card>
				<Card title={m.admin_kit_page_widths()} description="--admin-page-*">
					<Stack gap="tight">
						{#each PAGE_WIDTHS as [token, px, use] (token)}
							<Inline gap="loose" wrap={false}>
								<code class="type-caption w-44 shrink-0 font-mono">{token}</code>
								<span class="type-help w-16 shrink-0 tabular-nums">{px}</span>
								<span class="type-help ink-subdued min-w-0">{use()}</span>
							</Inline>
						{/each}
					</Stack>
				</Card>

				<!-- ── Cards ── -->
				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2 [&>*]:min-w-0">
					<Card title={s.cardTitle} description={s.cardDescription}>
						{#snippet titleMeta()}<Badge status="active" tone="success" label={s.badges[0]} />{/snippet}
						{#snippet action()}<LinkAction href="#">{s.action}</LinkAction>{/snippet}
						<p class="type-body">{s.body}</p>
						{#snippet footer()}<Button variant="outline" size="sm">{s.action}</Button>{/snippet}
					</Card>
					<Card title={s.sectionTitle} flush>
						<Section title={s.sectionTitle} description={s.sectionDescription}>
							<p class="type-body">{s.body}</p>
						</Section>
						<Section title={s.cardTitle}>
							<p class="type-body ink-subdued">{s.caption}</p>
						</Section>
					</Card>
					<Card title="Card tone=critical" tone="critical" description={s.error}>
						<Button variant="outline" class="text-destructive">{s.discard}</Button>
					</Card>
					<Card title="Card flush + List / ListRow" flush>
						{#snippet action()}<LinkAction href="#">{s.action}</LinkAction>{/snippet}
						<List>
							{#each s.orders as o (o.id)}
								<ListRow href="#" title={o.id} meta={o.who} titleClass="font-mono">
									{#snippet trailing()}
										<Badge domain="payment" status={o.status} />
										<span>{o.total}</span>
									{/snippet}
								</ListRow>
							{/each}
						</List>
					</Card>
				</div>

				<!-- ── Forms ── -->
				<Card title="FormField · TextInput · Select · Textarea" description={m.admin_kit_forms_desc()}>
					<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
						<FormField label={s.label} help={s.help}>
							{#snippet control(a)}
								<TextInput id={a.id} aria-describedby={a.describedBy} placeholder={s.placeholder} />
							{/snippet}
						</FormField>
						<FormField label={s.label} error={s.error} required>
							{#snippet control(a)}
								<TextInput id={a.id} aria-describedby={a.describedBy} aria-invalid="true" required />
							{/snippet}
						</FormField>
						<FormField label={s.note} optional help={s.help}>
							{#snippet control(a)}
								<Textarea id={a.id} aria-describedby={a.describedBy} />
							{/snippet}
						</FormField>
						<FormField label={s.selectLabel} help="width=medium">
							{#snippet control(a)}
								<Select id={a.id} aria-describedby={a.describedBy} width="medium">
									{#each s.selectOptions as o (o)}<option>{o}</option>{/each}
								</Select>
							{/snippet}
						</FormField>
						<FormField label={s.numberLabel} help="width=short · suffix">
							{#snippet control(a)}
								<TextInput id={a.id} aria-describedby={a.describedBy} type="number" value="24" width="short" suffix={s.hours} class="tabular-nums" />
							{/snippet}
						</FormField>
						<FormField label={s.moneyLabel} help="width=short · prefix">
							{#snippet control(a)}
								<TextInput id={a.id} aria-describedby={a.describedBy} inputmode="decimal" placeholder="0.00" width="short" prefix="฿" class="tabular-nums" />
							{/snippet}
						</FormField>
						<FormField label={s.label} help="disabled">
							{#snippet control(a)}
								<TextInput id={a.id} aria-describedby={a.describedBy} value={s.placeholder} disabled />
							{/snippet}
						</FormField>
					</div>
				</Card>

				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2 [&>*]:min-w-0">
					<Card title="SwitchRow · CheckboxRow" description={m.admin_kit_rows_desc()}>
						<Stack gap="tight">
							<SwitchRow label={s.switchLabel} bind:checked={switchOn} />
							<SwitchRow label={s.switchLabel} description={s.switchHelp} />
							<SwitchRow label={s.switchLabel} disabled />
							<CheckboxRow label={s.checkLabel} checked />
							<CheckboxRow label={s.checkLabel} description={s.help} />
						</Stack>
					</Card>
					<Card title="Stack · Inline · Toolbar · LinkAction">
						<Toolbar label={m.admin_kit_toolbar()}>
							{#snippet start()}
								<TextInput type="search" placeholder={s.search} aria-label={s.search} width="medium" />
							{/snippet}
							{#snippet end()}
								<Button variant="outline">{s.newFolder}</Button>
								<Button>{s.upload}</Button>
							{/snippet}
						</Toolbar>
						<Inline justify="between">
							<span class="type-body">{s.label}</span>
							<LinkAction>{s.action}</LinkAction>
						</Inline>
					</Card>
				</div>

				<!-- ── Data ── -->
				<Card title="DataTable" description={m.admin_kit_table_desc()} flush>
					<DataTable {columns} rows={[...s.orders]} getKey={(r) => r.id} bare rowHref={() => '#'} rowLabel={(r) => r.id} />
				</Card>

				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2 [&>*]:min-w-0">
					<Card title="DescriptionList" description="layout=stacked · layout=columns">
						<DescriptionList items={s.dl.map(([term, value]) => ({ term, value }))} />
						<DescriptionList layout="columns" items={s.dl.slice(0, 2).map(([term, value]) => ({ term, value }))} />
					</Card>
					<Card title="Badge" description={m.admin_kit_badge_desc({ role: 'type-caption' })}>
						<Inline>
							{#each TONES as tone, i (tone)}
								<Badge status={tone} {tone} label={s.badges[i]} />
							{/each}
						</Inline>
						<Inline>
							<Badge status="x" tone="attention" progress="incomplete" label={s.badges[1]} />
							<Badge status="x" tone="warning" progress="partial" label={s.badges[2]} />
							<Badge status="x" tone="success" progress="complete" label={s.badges[0]} />
						</Inline>
					</Card>
				</div>

				<div class="grid grid-cols-2 gap-[var(--admin-space-section)] lg:grid-cols-4">
					<StatCard label={s.stat} value="฿12,480" hint={s.statHint} lead />
					<StatCard label={s.stat} value={18} tone="good" />
					<StatCard label={s.stat} value={3} tone="warn" href="#" />
					<StatCard label={s.stat} value={null} />
				</div>

				<!-- ── Feedback ── -->
				<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-2 [&>*]:min-w-0">
					<Card title="EmptyState">
						<EmptyState title={s.emptyTitle} description={s.emptyBody}>
							{#snippet action()}<Button>{s.action}</Button>{/snippet}
						</EmptyState>
						<EmptyState size="sm" title={s.emptyTitle} />
					</Card>
					<Card title="Banner">
						<Banner tone="info">{s.banner}</Banner>
						<Banner tone="success" title={s.save}>{s.body}</Banner>
						<Banner tone="attention">{s.banner}</Banner>
						<Banner tone="critical" title={s.error}>{s.help}</Banner>
					</Card>
				</div>

				<Card title="SaveBar" description={m.admin_kit_savebar_desc()}>
					<SwitchRow label={m.admin_kit_dirty()} bind:checked={dirty} />
					<div class="overflow-hidden rounded-[var(--admin-radius-control)] border border-dashed border-border">
						<SaveBar {dirty} alwaysVisible onSave={() => (dirty = false)} onDiscard={() => (dirty = false)} saveLabel={s.save} message={dirty ? s.unsaved : undefined} class="static mx-0 mt-0 sm:mx-0 lg:mx-0" />
					</div>
				</Card>
			</Stack>
		</div>
	{/if}
</Page>
