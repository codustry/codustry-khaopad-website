<script lang="ts">
	import { Languages } from '@lucide/svelte';
	import { getLocale } from '$lib/paraglide/runtime';
	import * as m from '$lib/paraglide/messages';
	import { localeEndonym } from '$lib/i18n/admin-locale';
	import { ADMIN_LOCALES, writeAdminLocaleCookie } from '$lib/i18n/admin-locale-client';
	import ActionMenu, { type MenuAction } from './ActionMenu.svelte';

	/**
	 * Admin UI language menu. The trigger names the CURRENT language
	 * ("English" / "ไทย"); it used to show the target ("TH"), which read
	 * as the current state (AUDIT S11). Language names are endonyms, so
	 * each is readable by the people who need it whatever the UI language.
	 *
	 * Only admin-complete locales are listed (ADMIN_LOCALES: at least 98%
	 * of the admin's strings translated, computed at build time). A
	 * deployment that compiles an extra storefront locale does not get a
	 * half-English admin offered in this menu.
	 */
	let {
		variant = 'menu'
	}: {
		/**
		 * `menu`: the top-bar button that opens a menu (md and up).
		 * `list`: the options as full-width 44px rows, for the phone
		 * account sheet (AccountMenu), where a nested menu would be clipped.
		 */
		variant?: 'menu' | 'list';
	} = $props();
	const uid = $props.id();
	const listLabelId = `${uid}-label`;

	const current = $derived(getLocale());

	/**
	 * Switch the admin UI locale **without changing the URL**.
	 *
	 * The admin has its own locale, separate from the storefront: the
	 * KP_ADMIN_LOCALE cookie (path /admin) plus, for a signed-in user, a
	 * saved preference (users.admin_locale). POST /admin/locale sets
	 * both. The cookie is also written here first, so the choice still
	 * applies if the request fails.
	 *
	 * Paraglide's `setLocale()` is not used: on the admin its strategy
	 * (`custom-adminCookie`) deliberately writes nothing, and the
	 * storefront's `url` / PARAGLIDE_LOCALE strategies must not be touched.
	 */
	async function switchLocale(next: string) {
		if (typeof document === 'undefined' || next === current) return;
		writeAdminLocaleCookie(next);
		try {
			await fetch('/admin/locale', {
				method: 'POST',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ locale: next })
			});
		} catch {
			// Offline: the cookie alone still switches this browser.
		}
		// Full reload picks up the new locale via SSR. We can't use
		// invalidateAll() here: Paraglide messages are bound at the module
		// scope and a soft data refresh doesn't re-evaluate them.
		window.location.reload();
	}

	const items = $derived<MenuAction[]>(
		ADMIN_LOCALES.map((locale) => ({
			label: locale === current ? `${localeEndonym(locale)} ✓` : localeEndonym(locale),
			onSelect: () => switchLocale(locale)
		}))
	);
</script>

{#if variant === 'list'}
	<div role="group" aria-labelledby={listLabelId} class="space-y-1.5">
		<p id={listLabelId} class="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
			<Languages class="h-3.5 w-3.5" aria-hidden="true" />
			{m.admin_locale_menu({ language: localeEndonym(current) })}
		</p>
		<div class="grid gap-1 rounded-[var(--admin-radius-control)] bg-muted p-1 grid-cols-2">
			{#each items as item (item.label)}
				<button
					type="button"
					onclick={item.onSelect}
					class="flex min-h-11 items-center justify-center rounded-md px-3 text-sm hover:bg-card focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					{item.label}
				</button>
			{/each}
		</div>
	</div>
{:else}
	<ActionMenu
		{items}
		label={m.admin_locale_menu({ language: localeEndonym(current) })}
		triggerClass="inline-flex h-11 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
	>
		{#snippet trigger()}
			<Languages class="h-4 w-4" aria-hidden="true" />
			<span class="hidden sm:inline">{localeEndonym(current)}</span>
		{/snippet}
	</ActionMenu>
{/if}
