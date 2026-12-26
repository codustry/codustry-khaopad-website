<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { ArrowDown, ArrowUp, Trash2 } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import { confirmAction, confirmSubmit } from '$lib/components/admin';
	import {
		Page,
		Card,
		Stack,
		Banner,
		FormField,
		TextInput,
		Select,
		EmptyState
	} from '$lib/components/admin/kit';
	import type {
		NavigationMenuRecord,
		NavigationItemKind,
	} from '$lib/server/content/types';

	let {
		data,
		form,
	}: {
		data: {
			menus: NavigationMenuRecord[];
			targets: {
				pages: Array<{ id: string; slug: string; title: string }>;
				articles: Array<{ id: string; slug: string; title: string }>;
				categories: Array<{ id: string; slug: string; name: string }>;
				tags: Array<{ id: string; slug: string; name: string }>;
			};
		};
		form: { ok?: boolean; error?: string } | null;
	} = $props();

	let createMenuOpen = $state(false);
	// This page has no route params, so `data.menus` only changes when we mutate
	// it ourselves. Defaulting the tab selection once is intended — re-seeding on
	// invalidation would yank the user off the menu they're editing.
	// svelte-ignore state_referenced_locally
	let activeMenuId = $state<string | null>(data.menus[0]?.id ?? null);

	// Add-item form state, scoped to the active menu.
	let addLabelEn = $state('');
	let addLabelTh = $state('');
	let addKind = $state<NavigationItemKind>('page');
	let addTargetId = $state('');
	let addCustomUrl = $state('');

	const activeMenu = $derived(data.menus.find((mn) => mn.id === activeMenuId) ?? null);
	type Item = NavigationMenuRecord['items'][number];
	const byPosition = (a: Item, b: Item) => a.position - b.position;
	const items = $derived(
		(activeMenu?.items ?? []).filter((it) => !it.parentId).sort(byPosition)
	);
	/**
	 * Child items, by parent. The editor used to drop them, so imported or
	 * seeded sub-items could not be seen, reordered or deleted. An item
	 * whose parent is gone is listed at the top level instead.
	 */
	const childrenOf = $derived.by(() => {
		const all = activeMenu?.items ?? [];
		const ids = new Set(all.map((it) => it.id));
		const map: Record<string, Item[]> = {};
		for (const it of all) {
			if (it.parentId && ids.has(it.parentId)) (map[it.parentId] ??= []).push(it);
		}
		for (const list of Object.values(map)) list.sort(byPosition);
		return map;
	});
	const orphans = $derived(
		(activeMenu?.items ?? [])
			.filter((it) => it.parentId && !(activeMenu?.items ?? []).some((p) => p.id === it.parentId))
			.sort(byPosition)
	);
	const topLevel = $derived([...items, ...orphans]);

	let deleteMenuForm = $state<HTMLFormElement | null>(null);
	async function deleteMenu() {
		if (!activeMenu) return;
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: menuLabel(activeMenu) }),
			body: m.admin_delete_menu_body(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) deleteMenuForm?.requestSubmit();
	}

	function targetOptions() {
		switch (addKind) {
			case 'page':
				return data.targets.pages.map((p) => ({ id: p.id, label: `${p.title} (/${p.slug})` }));
			case 'article':
				return data.targets.articles.map((a) => ({ id: a.id, label: `${a.title} (/blog/${a.slug})` }));
			case 'category':
				return data.targets.categories.map((c) => ({ id: c.id, label: `${c.name} (?category=${c.slug})` }));
			case 'tag':
				return data.targets.tags.map((t) => ({ id: t.id, label: `${t.name} (?tag=${t.slug})` }));
			default:
				return [];
		}
	}

	function resetAdd() {
		addLabelEn = '';
		addLabelTh = '';
		addKind = 'page';
		addTargetId = '';
		addCustomUrl = '';
	}

	/** Built-in menus get a translated name; their stored label is English. */
	const STOCK_MENUS: Record<string, { label: string; name: () => string }> = {
		primary: { label: 'Primary', name: m.admin_nav_menu_primary },
		footer: { label: 'Footer', name: m.admin_nav_menu_footer },
	};
	function menuLabel(menu: NavigationMenuRecord): string {
		const stock = STOCK_MENUS[menu.key];
		return stock && (!menu.label || menu.label === stock.label) ? stock.name() : menu.label;
	}

	const KIND_LABEL: Record<NavigationItemKind, () => string> = {
		page: m.admin_nav_kind_page,
		article: m.admin_nav_kind_article,
		category: m.admin_nav_kind_category,
		tag: m.admin_nav_kind_tag,
		custom: m.admin_nav_kind_custom,
	};

	function itemLabel(item: Item): string {
		const labels = item.labels as Record<string, string | undefined>;
		return labels[getLocale()] ?? item.labels.en ?? item.labels.th ?? m.admin_nav_unlabeled();
	}

	function itemDisplay(item: Item): string {
		const target =
			item.kind === 'custom'
				? item.customUrl
				: item.kind === 'page'
					? data.targets.pages.find((p) => p.id === item.targetId)?.slug
					: item.kind === 'article'
						? data.targets.articles.find((a) => a.id === item.targetId)?.slug
						: item.kind === 'category'
							? data.targets.categories.find((c) => c.id === item.targetId)?.slug
							: data.targets.tags.find((t) => t.id === item.targetId)?.slug;
		return `${KIND_LABEL[item.kind]?.() ?? item.kind}: ${target ?? '?'}`;
	}
</script>

<svelte:head>
	<title>{m.cms_navigation()} — {adminBrand()}</title>
</svelte:head>

{#snippet itemRow(item: Item, i: number, count: number, depth: number)}
	<li>
		<div
			class="flex min-h-[var(--admin-row-h)] items-center gap-1 py-1.5 pr-[var(--admin-space-card)] {depth > 0
				? 'pl-[calc(var(--admin-space-card)+1.5rem)]'
				: 'pl-[var(--admin-space-card)]'}"
		>
			<div class="min-w-0 flex-1">
				<div class="type-label truncate">
					{#if depth > 0}<span class="ink-subdued" aria-hidden="true">↳ </span>{/if}{itemLabel(item)}
				</div>
				<div class="type-help ink-subdued truncate">{itemDisplay(item)}</div>
			</div>
			<form method="POST" action="?/moveItem" use:enhance>
				<input type="hidden" name="id" value={item.id} />
				<input type="hidden" name="direction" value="up" />
				<Button
					type="submit"
					variant="ghost"
					size="icon"
					disabled={i === 0}
					aria-label={`${m.admin_nav_move_up()}: ${itemLabel(item)}`}
					title={m.admin_nav_move_up()}
				>
					<ArrowUp aria-hidden="true" />
				</Button>
			</form>
			<form method="POST" action="?/moveItem" use:enhance>
				<input type="hidden" name="id" value={item.id} />
				<input type="hidden" name="direction" value="down" />
				<Button
					type="submit"
					variant="ghost"
					size="icon"
					disabled={i === count - 1}
					aria-label={`${m.admin_nav_move_down()}: ${itemLabel(item)}`}
					title={m.admin_nav_move_down()}
				>
					<ArrowDown aria-hidden="true" />
				</Button>
			</form>
			<form
				method="POST"
				action="?/deleteItem"
				use:enhance={confirmSubmit({
					title: m.admin_delete_named_confirm({ name: itemLabel(item) }),
					body: childrenOf[item.id]?.length
						? m.admin_nav_delete_with_children()
						: m.admin_delete_cannot_undo(),
					confirmLabel: m.cms_delete(),
					tone: 'critical'
				})}
			>
				<input type="hidden" name="id" value={item.id} />
				<Button
					type="submit"
					variant="ghost"
					size="icon"
					class="text-destructive hover:text-destructive"
					aria-label={`${m.cms_delete()}: ${itemLabel(item)}`}
					title={m.cms_delete()}
				>
					<Trash2 aria-hidden="true" />
				</Button>
			</form>
		</div>
		{#if childrenOf[item.id]?.length}
			<ul class="divide-y divide-border border-t border-border">
				{#each childrenOf[item.id] as child, ci (child.id)}
					{@render itemRow(child, ci, childrenOf[item.id].length, depth + 1)}
				{/each}
			</ul>
		{/if}
	</li>
{/snippet}

<Page
	width="default"
	title={m.cms_navigation()}
	description={m.cms_navigation_help()}
	secondaryActions={[
		{
			label: createMenuOpen ? m.cms_cancel() : m.cms_navigation_new_menu(),
			onSelect: () => (createMenuOpen = !createMenuOpen)
		}
	]}
	moreActions={activeMenu && activeMenu.key !== 'primary' && activeMenu.key !== 'footer'
		? [
				{
					label: m.cms_navigation_delete_menu(),
					onSelect: deleteMenu,
					icon: Trash2,
					tone: 'critical'
				}
			]
		: []}
>
	<Stack gap="section">
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{/if}

		{#if createMenuOpen}
			<Card title={m.cms_navigation_new_menu()}>
				<form
					method="POST"
					action="?/createMenu"
					use:enhance={() =>
						async ({ update, result }) => {
							await update();
							if (result.type === 'success') createMenuOpen = false;
						}}
				>
					<Stack>
						<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
							<FormField label={m.cms_navigation_menu_label()} required>
								{#snippet control(a)}
									<TextInput id={a.id} aria-describedby={a.describedBy} name="label" required />
								{/snippet}
							</FormField>
							<FormField
								label={m.cms_navigation_menu_key()}
								help={m.admin_nav_menu_key_help()}
								required
							>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										aria-describedby={a.describedBy}
										name="key"
										required
										autocapitalize="off"
										spellcheck={false}
										class="font-mono"
									/>
								{/snippet}
							</FormField>
						</div>
						<div>
							<Button type="submit">{m.cms_navigation_create_menu()}</Button>
						</div>
					</Stack>
				</form>
			</Card>
		{/if}

		<!-- Menu switcher: 44px tabs on phones. -->
		<div role="tablist" aria-label={m.cms_navigation()} class="flex flex-wrap gap-2">
			{#each data.menus as menu (menu.id)}
				<button
					type="button"
					role="tab"
					aria-selected={activeMenuId === menu.id}
					onclick={() => (activeMenuId = menu.id)}
					class="type-body inline-flex min-h-11 items-center rounded-[var(--admin-radius-control)] border px-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:min-h-9 {activeMenuId ===
					menu.id
						? 'border-foreground bg-foreground text-background type-medium'
						: 'border-input bg-card text-foreground hover:bg-muted'}"
				>
					{menuLabel(menu)}
					{#if !STOCK_MENUS[menu.key]}
						<span class="type-help ml-1.5 opacity-70">({menu.key})</span>
					{/if}
				</button>
			{/each}
		</div>

		{#if activeMenu}
			<Card title={menuLabel(activeMenu)} flush>
				{#if topLevel.length === 0}
					<EmptyState class="border-0" title={m.cms_navigation_items_empty()} />
				{:else}
					<ul class="divide-y divide-border">
						{#each topLevel as item, i (item.id)}
							{@render itemRow(item, i, topLevel.length, 0)}
						{/each}
					</ul>
				{/if}
			</Card>

			<Card title={m.cms_navigation_add_item()}>
				<form
					method="POST"
					action="?/addItem"
					use:enhance={() =>
						async ({ update, result }) => {
							await update();
							if (result.type === 'success') resetAdd();
						}}
				>
					<input type="hidden" name="menu_id" value={activeMenu.id} />
					<Stack>
						<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
							<FormField label={`${m.cms_navigation_label()} (${m.admin_article_content_th()})`}>
								{#snippet control(a)}
									<TextInput id={a.id} name="label_th" bind:value={addLabelTh} />
								{/snippet}
							</FormField>
							<FormField label={`${m.cms_navigation_label()} (${m.admin_article_content_en()})`} required>
								{#snippet control(a)}
									<TextInput id={a.id} name="label_en" bind:value={addLabelEn} required />
								{/snippet}
							</FormField>
						</div>
						<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
							<FormField label={m.cms_navigation_kind()}>
								{#snippet control(a)}
									<Select id={a.id} name="kind" bind:value={addKind}>
										<option value="page">{m.admin_nav_kind_page()}</option>
										<option value="article">{m.admin_nav_kind_article()}</option>
										<option value="category">{m.admin_nav_kind_category()}</option>
										<option value="tag">{m.admin_nav_kind_tag()}</option>
										<option value="custom">{m.admin_nav_kind_custom()}</option>
									</Select>
								{/snippet}
							</FormField>
							{#if addKind === 'custom'}
								<FormField label={m.cms_navigation_custom_url()}>
									{#snippet control(a)}
										<TextInput
											id={a.id}
											name="custom_url"
											type="url"
											inputmode="url"
											bind:value={addCustomUrl}
											placeholder="https://…"
											class="font-mono"
										/>
									{/snippet}
								</FormField>
							{:else}
								<FormField label={m.cms_navigation_target()}>
									{#snippet control(a)}
										<Select id={a.id} name="target_id" bind:value={addTargetId}>
											<option value="">— {m.cms_navigation_pick()} —</option>
											{#each targetOptions() as opt (opt.id)}
												<option value={opt.id}>{opt.label}</option>
											{/each}
										</Select>
									{/snippet}
								</FormField>
							{/if}
						</div>
						<div>
							<Button type="submit" variant="outline">{m.cms_navigation_add_item()}</Button>
						</div>
					</Stack>
				</form>
			</Card>

			<form bind:this={deleteMenuForm} method="POST" action="?/deleteMenu" class="hidden" use:enhance>
				<input type="hidden" name="id" value={activeMenu.id} />
			</form>
		{/if}
	</Stack>
</Page>
