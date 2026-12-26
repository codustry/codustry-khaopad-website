<script lang="ts">
	/**
	 * Phone tab bar (below `lg`), the pattern of the Shopify mobile app:
	 * four primary destinations plus "More", which opens the drawer with
	 * the full navigation, Create shortcuts, Settings and the user menu.
	 *
	 * Built from the same nav registry as the sidebar, so role and plugin
	 * gating apply unchanged: with the shop on it reads Home · Orders ·
	 * Products · Articles, without it Home · Articles · Pages · Media (see
	 * mobileTabItems in sidebar-nav.ts).
	 *
	 * Height is 56px plus the home-indicator inset; the admin root exposes
	 * that as `--admin-tabbar-h` so the page, the SaveBar and toasts clear
	 * it.
	 */
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import { Ellipsis } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import {
		isNavItemActive,
		isSettingsHubGroup,
		listNavGroups,
		mobileTabItems,
		type NavItem
	} from './sidebar-nav';

	let {
		role,
		enabledPlugins = [],
		counts = {},
		moreOpen = false,
		onMore
	}: {
		role: string;
		enabledPlugins?: ReadonlyArray<string>;
		counts?: Record<string, number>;
		moreOpen?: boolean;
		onMore: () => void;
	} = $props();

	const groups = $derived(listNavGroups(enabledPlugins));
	const allItems = $derived(groups.flatMap((g) => g.items));
	const visible = $derived(
		groups
			.filter((g) => !isSettingsHubGroup(g.id))
			.flatMap((g) => g.items)
			.filter((it) => !it.roles || (it.roles as readonly string[]).includes(role))
	);
	const tabs = $derived(mobileTabItems(visible));
	const currentPath = $derived(page.url.pathname);
	const activeTab = $derived(tabs.find((it) => isNavItemActive(currentPath, it, allItems)));

	const itemClass =
		'relative flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-xs focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring';

	function badge(item: NavItem): number {
		return counts[item.href] ?? 0;
	}
</script>

<nav
	class="fixed inset-x-0 bottom-0 z-30 border-t border-border bg-card/95 pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)] backdrop-blur supports-[backdrop-filter]:bg-card/85 lg:hidden"
	aria-label={m.admin_tabbar_label()}
	data-admin-tabbar
>
	<ul class="flex">
		{#each tabs as item (item.href)}
			{@const Icon = item.icon}
			{@const active = activeTab?.href === item.href && !moreOpen}
			{@const count = badge(item)}
			<li class="flex flex-1">
				<a
					href={resolve(item.href)}
					class={cn(itemClass, active ? 'font-medium text-foreground' : 'text-muted-foreground')}
					aria-current={active ? 'page' : undefined}
				>
					<span class="relative">
						<Icon class={cn('h-5 w-5', active && 'text-primary')} aria-hidden="true" />
						{#if count > 0}
							<span
								class="absolute -right-2.5 -top-1.5 min-w-4 rounded-full bg-[color:var(--admin-attention)] px-1 text-center text-xs font-medium leading-4 tabular-nums text-white"
								aria-hidden="true">{count > 99 ? '99+' : count}</span
							>
						{/if}
					</span>
					<span class="max-w-full truncate">{item.label()}</span>
					{#if count > 0}
						<span class="sr-only">{m.admin_nav_badge({ count: String(count) })}</span>
					{/if}
				</a>
			</li>
		{/each}
		<li class="flex flex-1">
			<button
				type="button"
				onclick={onMore}
				class={cn(itemClass, moreOpen ? 'font-medium text-foreground' : 'text-muted-foreground')}
				aria-expanded={moreOpen}
				aria-controls="admin-mobile-nav"
			>
				<Ellipsis class={cn('h-5 w-5', moreOpen && 'text-primary')} aria-hidden="true" />
				<span>{m.admin_tabbar_more()}</span>
			</button>
		</li>
	</ul>
</nav>
