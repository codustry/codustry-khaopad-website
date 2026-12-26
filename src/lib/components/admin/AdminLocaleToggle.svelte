<script lang="ts">
	import { Languages } from '@lucide/svelte';
	import { getLocale, locales, cookieName, cookieMaxAge } from '$lib/paraglide/runtime';
	import * as m from '$lib/paraglide/messages';
	import ActionMenu, { type MenuAction } from './ActionMenu.svelte';

	/**
	 * Admin UI language menu. The trigger names the CURRENT language
	 * ("English" / "ไทย"); it used to show the target ("TH"), which read
	 * as the current state (AUDIT S11). Language names are endonyms, so
	 * each is readable by the people who need it whatever the UI language.
	 */
	const ENDONYMS: Record<string, string> = { en: 'English', th: 'ไทย' };
	const nameOf = (locale: string) => ENDONYMS[locale] ?? locale.toUpperCase();

	const current = $derived(getLocale());

	/**
	 * Switch the CMS UI locale **without changing the URL**.
	 *
	 * Why we don't call Paraglide's built-in `setLocale()`:
	 *   `setLocale()` walks every strategy in the configured array
	 *   `["url", "cookie", "baseLocale"]`. The URL strategy fires first
	 *   and rewrites `window.location.href` via `localizeUrl()` — for a
	 *   path like `/admin/articles` that turns into `/th/admin/articles`,
	 *   which is wrong: the CMS surface is intentionally locale-prefix-
	 *   free (private route, cookie-only locale, no SEO need). There is
	 *   no per-strategy opt-out on `setLocale()` itself, so we write the
	 *   cookie by hand and reload.
	 *
	 * The `(www)` public site keeps the URL strategy untouched so
	 * `/en/blog` ↔ `/th/blog` continues to work correctly there.
	 */
	function switchLocale(next: string) {
		if (typeof document === 'undefined' || next === current) return;
		document.cookie = `${cookieName}=${next}; path=/; max-age=${cookieMaxAge}; SameSite=Lax`;
		// Full reload picks up the new locale via SSR. We can't use
		// invalidateAll() here: Paraglide messages are bound at the module
		// scope and a soft data refresh doesn't re-evaluate them.
		window.location.reload();
	}

	const items = $derived<MenuAction[]>(
		locales.map((locale) => ({
			label: locale === current ? `${nameOf(locale)} ✓` : nameOf(locale),
			onSelect: () => switchLocale(locale)
		}))
	);
</script>

<ActionMenu
	{items}
	label={m.admin_locale_menu({ language: nameOf(current) })}
	triggerClass="inline-flex h-11 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
>
	{#snippet trigger()}
		<Languages class="h-4 w-4" aria-hidden="true" />
		<span class="hidden sm:inline">{nameOf(current)}</span>
	{/snippet}
</ActionMenu>
