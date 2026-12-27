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
		type SettingsHubSection
	} from './sidebar-nav';
	import Card from './Card.svelte';
	import List from './kit/List.svelte';
	import ListRow from './kit/ListRow.svelte';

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

{#if sections.length > 0}
	<!--
		One card per section with a divided list of rows (admin kit Card +
		ListRow), as in Shopify's settings index. It used to be one bordered
		card per item, 20-odd cards stacked on a phone.
	-->
	<section class="mb-8" aria-labelledby="settings-hub-title">
		<h2 id="settings-hub-title" class="type-heading mb-3">
			{m.admin_settings_hub_title()}
		</h2>
		<!-- One column: the settings screens are a centred narrow page (CS-13). -->
		<div class="grid items-start gap-[var(--admin-space-section)] [&>*]:min-w-0">
			{#each sections as section (section.key)}
				<Card title={section.title()} flush>
					<List>
						{#each section.items as item (item.href)}
							{@const Icon = item.icon}
							<ListRow href={resolve(item.href)} title={item.label()} meta={DESCRIPTIONS[item.href]?.()} wrapMeta>
								{#snippet leading()}
									<span class="grid h-8 w-8 place-items-center rounded-md bg-muted text-muted-foreground">
										<Icon class="h-4 w-4" aria-hidden="true" />
									</span>
								{/snippet}
								{#snippet trailing()}
									<ChevronRight class="h-4 w-4 text-muted-foreground" aria-hidden="true" />
								{/snippet}
							</ListRow>
						{/each}
					</List>
				</Card>
			{/each}
		</div>
	</section>
{/if}
