<script lang="ts">
	/**
	 * Settings hub cards: everything that used to sit in the sidebar's
	 * "Administration" group (users, content model, integrations, audit),
	 * grouped by job, as in Shopify's settings index.
	 *
	 * Read from the nav registry's settings-hub group, so role gating
	 * applies and items a plugin adds to that group appear here without
	 * extra wiring (under "More" unless sidebar-nav.ts knows the href).
	 */
	import { resolve } from '$app/paths';
	import { ChevronRight } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import {
		isPinnedNavHref,
		isSettingsHubGroup,
		listNavGroups,
		settingsHubSection,
		type NavItem,
		type SettingsHubSection
	} from './sidebar-nav';

	let { role, enabledPlugins = [] }: { role: string; enabledPlugins?: ReadonlyArray<string> } =
		$props();

	const SECTIONS: ReadonlyArray<{ key: SettingsHubSection; title: () => string }> = [
		{ key: 'people', title: m.admin_settings_hub_people },
		{ key: 'content_model', title: m.admin_settings_hub_content_model },
		{ key: 'integrations', title: m.admin_settings_hub_integrations },
		{ key: 'security', title: m.admin_settings_hub_security },
		{ key: 'more', title: m.admin_settings_hub_more }
	];

	const DESCRIPTIONS: Record<string, () => string> = {
		'/admin/users': m.admin_settings_desc_users,
		'/admin/content': m.admin_settings_desc_content,
		'/admin/specs': m.admin_settings_desc_specs,
		'/admin/webhooks': m.admin_settings_desc_webhooks,
		'/admin/api-keys': m.admin_settings_desc_api_keys,
		'/admin/settings/secrets': m.admin_settings_desc_credentials,
		'/admin/settings/connections': m.admin_settings_desc_connections,
		'/admin/audit': m.admin_settings_desc_audit,
		'/admin/settings/updates': m.admin_settings_desc_updates
	};

	const items = $derived(
		listNavGroups(enabledPlugins)
			.filter((g) => isSettingsHubGroup(g.id))
			.flatMap((g) => g.items)
			.filter(
				(it) =>
					!isPinnedNavHref(it.href) &&
					(!it.roles || (it.roles as readonly string[]).includes(role))
			)
	);

	const sections = $derived(
		SECTIONS.map((s) => ({
			...s,
			items: items.filter((it) => settingsHubSection(it.href) === s.key)
		})).filter((s) => s.items.length > 0)
	);
</script>

{#snippet card(item: NavItem)}
	{@const Icon = item.icon}
	{@const describe = DESCRIPTIONS[item.href]}
	<a
		href={resolve(item.href)}
		class="flex min-h-14 items-center gap-3 rounded-[var(--admin-radius-card)] border border-border bg-card p-3 shadow-[var(--admin-shadow-card)] transition-colors hover:border-ring/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
	>
		<span class="grid h-9 w-9 shrink-0 place-items-center rounded-md bg-muted text-muted-foreground">
			<Icon class="h-4 w-4" aria-hidden="true" />
		</span>
		<span class="min-w-0 flex-1">
			<span class="block truncate text-sm font-medium">{item.label()}</span>
			{#if describe}
				<span class="block text-xs text-muted-foreground">{describe()}</span>
			{/if}
		</span>
		<ChevronRight class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
	</a>
{/snippet}

{#if sections.length > 0}
	<section class="mb-8" aria-labelledby="settings-hub-title">
		<h2 id="settings-hub-title" class="mb-3 text-base font-semibold">
			{m.admin_settings_hub_title()}
		</h2>
		<div class="space-y-5">
			{#each sections as section (section.key)}
				<div>
					<h3 class="mb-2 text-xs font-medium text-muted-foreground">{section.title()}</h3>
					<ul class="grid gap-2 sm:grid-cols-2">
						{#each section.items as item (item.href)}
							<li>{@render card(item)}</li>
						{/each}
					</ul>
				</div>
			{/each}
		</div>
	</section>
{/if}
