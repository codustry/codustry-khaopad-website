<script lang="ts">
	import { resolve } from '$app/paths';
	import '../../../app.css';
	// Registers the admin's Paraglide strategy (KP_ADMIN_LOCALE cookie)
	// before anything below resolves a message on the client.
	import '$lib/i18n/admin-locale-client';
	import { afterNavigate, goto } from '$app/navigation';
	import * as m from '$lib/paraglide/messages';
	import { focusTrap } from '$lib/components/admin/focus-trap';
	import { ExternalLink, Menu, Search, X } from '@lucide/svelte';
	import Sidebar from '$lib/components/admin/Sidebar.svelte';
	import MobileTabBar from '$lib/components/admin/MobileTabBar.svelte';
	import AdminLocaleToggle from '$lib/components/admin/AdminLocaleToggle.svelte';
	import ThemeToggle from '$lib/components/admin/ThemeToggle.svelte';
	import AccountMenu from '$lib/components/admin/AccountMenu.svelte';
	import CommandPalette from '$lib/components/admin/CommandPalette.svelte';
	import Toaster from '$lib/components/admin/Toaster.svelte';
	import ConfirmHost from '$lib/components/admin/ConfirmHost.svelte';
	import NavigationProgress from '$lib/components/admin/NavigationProgress.svelte';
	import { openCommandPalette } from '$lib/components/admin/palette-event';
	import { theme } from '$lib/components/admin/theme.svelte';
	import { onMount } from 'svelte';
	import type { Snippet } from 'svelte';
	import type { LayoutData } from './$types';

	let {
		children,
		data,
	}: {
		children: Snippet;
		data: LayoutData;
	} = $props();

	let mobileOpen = $state(false);

	// The drawer is a modal: close it whenever a link inside it (or
	// anything else) navigates, so it never stays open over the new page.
	afterNavigate(() => {
		mobileOpen = false;
	});

	// Picks up the stored preference and follows OS changes while mounted.
	// The pre-paint class is set by the inline script in app.html; this
	// takes over ownership after hydration.
	onMount(() => theme.init());

	// The shortcut hint follows the platform: ⌘K on Apple devices, Ctrl K
	// elsewhere. Server render shows ⌘K; corrected after hydration.
	let shortcut = $state('⌘K');
	onMount(() => {
		if (!/Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent)) {
			shortcut = 'Ctrl K';
		}
	});

	async function logout() {
		try {
			await fetch('/api/auth/sign-out', { method: 'POST' });
		} catch {
			// network failure: still try to leave
		}
		goto(resolve('/(admin)/admin/login'), { invalidateAll: true });
	}

	// Re-derived per page so the sidebar sees route changes for active state.
	// data.user is null on the public-ish auth pages (login/signup).

	/**
	 * Global ⌘S / Ctrl+S (#160 C8).
	 *
	 * Mechanism: query the visible SaveBar's submit button and click it,
	 * rather than dispatching a CustomEvent each SaveBar subscribes to.
	 * Why: the SaveBar only renders while its form is dirty, so
	 * "querySelector found a [data-savebar-submit]" is already the exact
	 * "there is something to save" predicate — an event bus would make
	 * every SaveBar instance re-implement that same visibility check in
	 * a listener it must add and remove. Clicking the real button also
	 * reuses the form's own submit path (`use:enhance`, `form=` id
	 * associations, disabled-while-saving) for free.
	 *
	 * preventDefault fires unconditionally: even with nothing to save,
	 * the browser's "save this web page" dialog is never what an admin
	 * wants.
	 */
	function onGlobalKeydown(event: KeyboardEvent) {
		if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
		if (event.key.toLowerCase() !== 's') return;
		event.preventDefault();
		document.querySelector<HTMLButtonElement>('[data-savebar-submit]')?.click();
	}
</script>

<svelte:window onkeydown={onGlobalKeydown} />

<svelte:head>
	<!--
		Admin only: viewport-fit=cover lets env(safe-area-inset-*) report the
		notch and home indicator, so the tab bar and SaveBar can clear them.
		Rendered after app.html's viewport tag, so it wins on admin pages
		without changing the storefront's viewport.
	-->
	<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
	<link rel="preconnect" href="https://fonts.googleapis.com" />
	<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin="anonymous" />
	<link
		href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Thai:wght@300;400;500;600;700&family=IBM+Plex+Mono:wght@400;500;600&display=swap"
		rel="stylesheet"
	/>
</svelte:head>

<!--
	`data-surface="admin"` scopes the admin design tokens in app.css to this
	subtree: grey ground, white cards, the admin's own font, colour and
	radius. The storefront never renders inside it, and deployment CSS
	written for the storefront cannot reach in past it.
-->
{#if !data.user}
	<!-- Auth pages (login / signup) render full-bleed without the shell. -->
	<div data-surface="admin" class="min-h-screen">
		{@render children()}
	</div>
{:else}
	<!-- --admin-tabbar-h (phone tab bar height) is defined in app.css. -->
	<div data-surface="admin" class="min-h-screen">
		<!-- Skip link: first tab stop, jumps past the sidebar. -->
		<a
			href="#main-content"
			class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[60] focus:rounded-md focus:bg-primary focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-primary-foreground focus:shadow-lg"
		>
			{m.skip_to_content()}
		</a>
		<div class="admin-safe-x flex min-h-screen bg-background">
			<!--
				Desktop sidebar (lg+).

				Sticky to the viewport so long pages scroll their content while
				the nav stays visible. Inside, only the group list scrolls;
				Settings and the user menu stay pinned at the bottom.
			-->
			<div class="hidden shrink-0 lg:sticky lg:top-0 lg:block lg:h-screen">
				<Sidebar
					user={data.user}
					enabledPlugins={data.enabledPlugins}
					counts={data.navCounts}
					siteName={data.siteName}
					onLogout={logout}
				/>
			</div>

			<!-- Mobile drawer -->
			{#if mobileOpen}
				<div
					class="fixed inset-0 z-40 bg-black/50 lg:hidden"
					onclick={() => (mobileOpen = false)}
					role="presentation"
				></div>
				<!--
					focusTrap moves focus into the drawer, keeps Tab inside it,
					closes on Escape and hands focus back to the menu button.
				-->
				<div
					id="admin-mobile-nav"
					class="fixed inset-y-0 left-0 z-50 lg:hidden"
					role="dialog"
					aria-modal="true"
					aria-label={m.admin_nav_label()}
					use:focusTrap={{ onEscape: () => (mobileOpen = false) }}
				>
					<Sidebar
						user={data.user}
						enabledPlugins={data.enabledPlugins}
						counts={data.navCounts}
						siteName={data.siteName}
						variant="drawer"
						onLogout={logout}
						onClose={() => (mobileOpen = false)}
					/>
				</div>
			{/if}

			<!-- Main column -->
			<div class="flex min-w-0 flex-1 flex-col">
				<!--
					Top bar: global, not per page (page title and actions live in
					the page header, as in the Shopify admin). Search opens the
					⌘K palette, which until now nothing on screen revealed.
				-->
				<header
					class="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-border bg-background/85 px-3 backdrop-blur-sm sm:gap-3 sm:px-6 lg:px-8"
					inert={mobileOpen}
				>
					<button
						type="button"
						onclick={() => (mobileOpen = !mobileOpen)}
						class="grid h-11 w-11 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:hidden"
						aria-label={mobileOpen ? m.admin_menu_close() : m.admin_menu_open()}
						aria-expanded={mobileOpen}
						aria-controls="admin-mobile-nav"
					>
						{#if mobileOpen}
							<X class="h-4 w-4" />
						{:else}
							<Menu class="h-4 w-4" />
						{/if}
					</button>

					<button
						type="button"
						onclick={openCommandPalette}
						class="group flex h-11 min-w-0 flex-1 items-center rounded-[var(--admin-radius-control)] text-left focus-visible:outline-none md:max-w-md"
						aria-haspopup="dialog"
						aria-keyshortcuts="Meta+K Control+K"
					>
						<!--
							The 44px button is the tap target; the visible field is a
							36px filled pill inside it, so the bar does not carry a
							form-sized box (the kit's hit-area pattern for buttons).
						-->
						<span
							class="type-body ink-subdued flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[var(--admin-radius-control)] border border-border bg-card px-3 transition-colors group-hover:border-ring/60 group-focus-visible:ring-2 group-focus-visible:ring-ring"
						>
							<Search class="h-4 w-4 shrink-0" aria-hidden="true" />
							<span class="min-w-0 flex-1 truncate">{m.admin_search_trigger()}</span>
							<kbd
								class="type-caption hidden shrink-0 rounded border border-border bg-card px-1.5 font-mono sm:inline"
								aria-hidden="true">{shortcut}</kbd
							>
						</span>
					</button>

					<div class="hidden flex-1 md:block"></div>

					<!--
						Phones (below md): menu · search · account. View site, theme
						and language move into the account sheet; from md up they
						stay in the bar, as before.
					-->
					<div class="hidden shrink-0 items-center gap-2 sm:gap-3 md:flex">
						<a
							href={resolve('/')}
							target="_blank"
							rel="noopener noreferrer"
							class="inline-flex h-11 shrink-0 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
							title={m.admin_view_site_new_tab()}
						>
							<ExternalLink class="h-4 w-4" aria-hidden="true" />
							<span class="hidden md:inline">{m.admin_view_site()}</span>
							<span class="sr-only md:hidden">{m.admin_view_site()}</span>
							<span class="sr-only">({m.admin_opens_new_tab()})</span>
						</a>
						<ThemeToggle />
						<AdminLocaleToggle />
					</div>
					<AccountMenu user={data.user} onLogout={logout} />
				</header>

				<!--
					Page content. Padding and max-width belong to <PageShell>,
					which every page wraps its content in — applying them here
					too would double the padding on every page.
				-->
				<main id="main-content" tabindex="-1" class="flex-1 focus:outline-none" inert={mobileOpen}>
					{@render children()}
				</main>

				<!-- Keeps the end of the page clear of the phone tab bar. -->
				<div class="h-[var(--admin-tabbar-h)] shrink-0 lg:hidden" aria-hidden="true"></div>

				<!-- Phones: four destinations + More (opens the drawer). -->
				<div inert={mobileOpen}>
					<MobileTabBar
						role={data.user.role}
						enabledPlugins={data.enabledPlugins}
						counts={data.navCounts}
						moreOpen={mobileOpen}
						onMore={() => (mobileOpen = !mobileOpen)}
					/>
				</div>

				<!-- ⌘K. Reads the same nav registry the sidebar does. -->
				<CommandPalette role={data.user.role} enabledPlugins={data.enabledPlugins} />
			</div>
		</div>

		<!-- Feedback layers, mounted once: navigation progress, toasts, confirm dialogs. -->
		<NavigationProgress />
		<Toaster />
		<ConfirmHost />
	</div>
{/if}
