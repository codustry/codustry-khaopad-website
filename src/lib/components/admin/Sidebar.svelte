<script lang="ts">
	/**
	 * The admin sidebar.
	 *
	 * Groups follow the operator's tasks (Home, Content, Shop, Site,
	 * Plugins, Administration; see sidebar-nav.ts). Settings and the user
	 * menu are pinned to the footer, outside the scrolling list, so they
	 * are on screen at 900px (AUDIT S3). Profile and Sign out live in the
	 * user menu.
	 *
	 * Count badges (pending comments and reviews, orders to fulfil) come
	 * from the layout load as `counts`, keyed by href. In the collapsed
	 * (64px) rail a count becomes a dot.
	 *
	 * Group headings are 12px, medium weight and sentence case: no
	 * uppercase and no tracking, which pulled Thai tone marks apart at the
	 * old 10px uppercase style (AUDIT S9).
	 */
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { ChevronDown, ChevronLeft, ChevronsUpDown, LogOut, UserCircle, X } from '@lucide/svelte';
	import { Avatar } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import ActionMenu, { type MenuAction } from './ActionMenu.svelte';
	import { isPinnedNavHref, listNavGroups, type NavItem } from './sidebar-nav';

	type User = { name: string; role: string };

	let {
		user,
		onLogout,
		enabledPlugins = [],
		counts = {},
		siteName = null,
		variant = 'rail',
		onClose
	}: {
		user: User;
		onLogout?: () => void;
		/**
		 * Opt-in plugin slugs from site settings (#193), supplied by the
		 * admin layout's load. Filtering here rather than at registration
		 * keeps SSR and hydration in step: both render from the same
		 * static registry narrowed by the same array.
		 */
		enabledPlugins?: ReadonlyArray<string>;
		/** Badge counts by nav href, from the layout load. */
		counts?: Record<string, number>;
		/** The site's own name from settings; falls back to the engine name. */
		siteName?: string | null;
		/** `rail` = desktop (collapsible); `drawer` = mobile (close button). */
		variant?: 'rail' | 'drawer';
		onClose?: () => void;
	} = $props();

	const COLLAPSE_KEY = 'khaopad:cms:sidebar:collapsed';
	const ADMIN_GROUP_KEY = 'khaopad:cms:sidebar:admin-open';

	// Collapse state persists across reloads via localStorage, hydrated on
	// mount to avoid an SSR/CSR mismatch. The drawer never collapses.
	let storedCollapsed = $state(false);
	let adminGroupStored = $state<boolean | null>(null);

	$effect(() => {
		if (typeof window === 'undefined') return;
		try {
			storedCollapsed = localStorage.getItem(COLLAPSE_KEY) === '1';
			const open = localStorage.getItem(ADMIN_GROUP_KEY);
			adminGroupStored = open === null ? null : open === '1';
		} catch {
			// Private mode etc: fall back to expanded.
		}
	});

	const collapsed = $derived(variant === 'rail' && storedCollapsed);

	function toggleCollapsed() {
		storedCollapsed = !storedCollapsed;
		try {
			localStorage.setItem(COLLAPSE_KEY, storedCollapsed ? '1' : '0');
		} catch {
			// ignore
		}
	}

	const currentPath = $derived(page.url.pathname);
	const groups = $derived(listNavGroups(enabledPlugins));
	const allItems = $derived(groups.flatMap((g) => g.items));

	function isActive(href: string) {
		// Exact match wins; otherwise treat as section root (e.g.
		// /admin/articles stays active on /admin/articles/new). A section
		// root does not light up for a sub-path that has its own nav item
		// (Settings vs Credentials at /admin/settings/secrets).
		if (currentPath === href) return true;
		if (!currentPath.startsWith(href + '/')) return false;
		return !allItems.some(
			(it) =>
				it.href !== href &&
				it.href.startsWith(href + '/') &&
				(currentPath === it.href || currentPath.startsWith(it.href + '/'))
		);
	}

	function canSee(item: NavItem) {
		return !item.roles || (item.roles as readonly string[]).includes(user.role);
	}

	const visibleGroups = $derived(
		groups
			.map((g) => ({
				id: g.id,
				title: g.title,
				items: g.items.filter((it) => canSee(it) && !isPinnedNavHref(it.href))
			}))
			.filter((g) => g.items.length > 0)
	);

	const settingsItem = $derived(
		allItems.find((it) => it.href === '/admin/settings' && canSee(it)) ?? null
	);

	// The Administration group is collapsed by default; it opens when it
	// holds the current page or when the user opened it last time.
	const adminGroupHasActive = $derived(
		visibleGroups.find((g) => g.id === 'admin')?.items.some((it) => isActive(it.href)) ?? false
	);
	const adminGroupOpen = $derived(adminGroupHasActive || adminGroupStored === true);

	function toggleAdminGroup() {
		adminGroupStored = !adminGroupOpen;
		try {
			localStorage.setItem(ADMIN_GROUP_KEY, adminGroupStored ? '1' : '0');
		} catch {
			// ignore
		}
	}

	const ROLE_LABELS: Record<string, () => string> = {
		super_admin: m.cms_role_super_admin,
		admin: m.cms_role_admin,
		editor: m.cms_role_editor,
		author: m.cms_role_author
	};
	const roleLabel = $derived(ROLE_LABELS[user.role]?.() ?? user.role);
	const displayName = $derived(siteName || 'Khao Pad');

	const userMenu = $derived<MenuAction[]>([
		{ label: m.cms_profile(), href: resolve('/(admin)/admin/profile'), icon: UserCircle },
		...(onLogout ? [{ label: m.account_sign_out(), onSelect: onLogout, icon: LogOut }] : [])
	]);

	const linkBase =
		'relative flex items-center gap-2.5 rounded-md px-2 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring';
	const linkIdle =
		'text-sidebar-foreground/85 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground';
	const linkActive = 'bg-card font-medium text-foreground shadow-[var(--admin-shadow-card)]';
</script>

{#snippet navLink(item: NavItem)}
	{@const Icon = item.icon}
	{@const active = isActive(item.href)}
	{@const count = counts[item.href] ?? 0}
	<a
		href={resolve(item.href)}
		title={collapsed ? item.label() : undefined}
		class={cn(
			linkBase,
			// Denser rail on desktop; 44px tap targets in the phone drawer.
			variant === 'drawer' ? 'min-h-11' : 'min-h-8',
			active ? linkActive : linkIdle,
			collapsed && 'justify-center px-0'
		)}
		aria-current={active ? 'page' : undefined}
	>
		<Icon class="h-4 w-4 shrink-0" aria-hidden="true" />
		{#if collapsed}
			<span class="sr-only">{item.label()}</span>
			{#if count > 0}
				<span
					class="absolute right-2 top-1.5 h-2 w-2 rounded-full bg-[color:var(--admin-attention)]"
					aria-hidden="true"
				></span>
				<span class="sr-only">{m.admin_nav_badge({ count: String(count) })}</span>
			{/if}
		{:else}
			<span class="min-w-0 flex-1 truncate">{item.label()}</span>
			{#if count > 0}
				<span
					class="ml-auto min-w-5 rounded-full bg-[color:var(--admin-attention-subdued)] px-1.5 text-center text-xs font-medium leading-5 tabular-nums text-[color:var(--admin-attention-text)]"
				>
					<span aria-hidden="true">{count > 99 ? '99+' : count}</span>
					<span class="sr-only">{m.admin_nav_badge({ count: String(count) })}</span>
				</span>
			{/if}
		{/if}
	</a>
{/snippet}

<aside
	class={cn(
		'flex h-full flex-col border-r border-sidebar-border bg-sidebar-background text-sidebar-foreground',
		'transition-[width] duration-200 ease-out',
		collapsed ? 'w-16' : variant === 'drawer' ? 'w-72 max-w-[85vw]' : 'w-60'
	)}
>
	<!-- Site row -->
	<div class="flex h-14 shrink-0 items-center gap-2 px-3">
		<a
			href={resolve('/(admin)/admin/dashboard')}
			class={cn(
				'flex min-w-0 flex-1 items-center gap-2.5 rounded-md py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
				collapsed && 'justify-center'
			)}
			title={displayName}
		>
			<span
				class="grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-primary text-sm font-semibold text-primary-foreground"
				aria-hidden="true"
			>
				{displayName.trim().charAt(0).toUpperCase() || 'K'}
			</span>
			{#if collapsed}
				<span class="sr-only">{displayName}</span>
			{:else}
				<span class="truncate text-sm font-semibold">{displayName}</span>
			{/if}
		</a>
		{#if variant === 'drawer' && onClose}
			<button
				type="button"
				onclick={onClose}
				class="grid h-11 w-11 shrink-0 place-items-center rounded-md text-sidebar-foreground/70 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
				aria-label={m.admin_menu_close()}
			>
				<X class="h-4 w-4" aria-hidden="true" />
			</button>
		{:else if variant === 'rail' && !collapsed}
			<button
				type="button"
				onclick={toggleCollapsed}
				class="grid h-8 w-8 shrink-0 place-items-center rounded-md text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
				aria-label={m.admin_sidebar_collapse()}
				title={m.admin_sidebar_collapse()}
			>
				<ChevronLeft class="h-4 w-4" aria-hidden="true" />
			</button>
		{/if}
	</div>

	<!-- Navigation groups (the only scrolling part) -->
	<nav class="flex-1 overflow-y-auto px-2 pb-3" aria-label={m.admin_nav_label()}>
		{#each visibleGroups as group, i (group.id)}
			{@const collapsible = group.id === 'admin' && !collapsed}
			<div class={cn(i > 0 && 'mt-4')}>
				{#if collapsed}
					{#if i > 0}<div class="mx-2 mb-2 border-t border-sidebar-border"></div>{/if}
				{:else if collapsible}
					<button
						type="button"
						class="flex w-full items-center justify-between rounded-md px-2 py-1 text-xs font-medium text-sidebar-foreground/70 hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
						aria-expanded={adminGroupOpen}
						aria-controls={`nav-group-${group.id}`}
						onclick={toggleAdminGroup}
					>
						<span>{group.title()}</span>
						<ChevronDown
							class={cn('h-3.5 w-3.5 transition-transform', !adminGroupOpen && '-rotate-90')}
							aria-hidden="true"
						/>
					</button>
				{:else if i > 0}
					<!-- The first group (Home) needs no heading. -->
					<div class="px-2 pb-1 text-xs font-medium text-sidebar-foreground/70">
						{group.title()}
					</div>
				{/if}
				{#if !collapsible || adminGroupOpen}
					<ul id={`nav-group-${group.id}`} class="space-y-0.5">
						{#each group.items as item (item.href)}
							<li>{@render navLink(item)}</li>
						{/each}
					</ul>
				{/if}
			</div>
		{/each}
	</nav>

	<!-- Pinned footer: Settings + user menu, outside the scroll area -->
	<div class="shrink-0 space-y-1 border-t border-sidebar-border p-2">
		{#if settingsItem}
			{@render navLink(settingsItem)}
		{/if}
		<div class={cn('flex items-center gap-1', collapsed && 'flex-col')}>
			<ActionMenu
				items={userMenu}
				label={m.admin_user_menu({ name: user.name })}
				align="start"
				placement="top"
				triggerClass={cn(
					'flex min-w-0 flex-1 items-center gap-2.5 rounded-md p-1.5 text-left hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring',
					collapsed && 'justify-center'
				)}
			>
				{#snippet trigger()}
					<Avatar name={user.name} size={collapsed ? 'sm' : 'md'} />
					{#if !collapsed}
						<span class="min-w-0 flex-1">
							<span class="block truncate text-sm font-medium">{user.name}</span>
							<span class="block truncate text-xs text-sidebar-foreground/70">{roleLabel}</span>
						</span>
						<ChevronsUpDown class="h-4 w-4 shrink-0 text-sidebar-foreground/60" aria-hidden="true" />
					{/if}
				{/snippet}
			</ActionMenu>
			{#if collapsed}
				<button
					type="button"
					onclick={toggleCollapsed}
					class="grid h-8 w-8 place-items-center rounded-md text-sidebar-foreground/60 hover:bg-sidebar-accent hover:text-sidebar-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sidebar-ring"
					aria-label={m.admin_sidebar_expand()}
					title={m.admin_sidebar_expand()}
				>
					<ChevronLeft class="h-4 w-4 rotate-180" aria-hidden="true" />
				</button>
			{/if}
		</div>
	</div>
</aside>
