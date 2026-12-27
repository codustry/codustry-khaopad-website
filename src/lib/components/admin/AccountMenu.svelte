<script lang="ts">
	/**
	 * Phone account menu: the avatar button at the right of the top bar.
	 *
	 * Below md the top bar is ☰ · search · account. View site, theme,
	 * language and sign out change rarely, so they live here instead of
	 * as three 36px icon buttons that squeezed the search field and were
	 * easy to mis-tap. From md up the top bar shows them directly, as
	 * before, and this button is hidden.
	 *
	 * A bottom sheet rather than a dropdown: it opens within thumb reach,
	 * every row is a full-width 48px target, and it traps focus like the
	 * other admin sheets (bits-ui Dialog, portalled into the admin surface
	 * so the admin tokens apply).
	 */
	import { resolve } from '$app/paths';
	import { ExternalLink, LogOut, Monitor, Moon, Sun, UserCircle } from '@lucide/svelte';
	import * as Sheet from '$lib/components/ui/sheet';
	import { Avatar } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import AdminLocaleToggle from './AdminLocaleToggle.svelte';
	import { theme } from './theme.svelte';

	let {
		user,
		onLogout
	}: {
		user: { name: string };
		onLogout: () => void;
	} = $props();

	let open = $state(false);

	const themes = [
		{ value: 'light', label: m.admin_theme_light, icon: Sun },
		{ value: 'dark', label: m.admin_theme_dark, icon: Moon },
		{ value: 'system', label: m.admin_theme_system, icon: Monitor }
	] as const;

	const rowClass =
		'flex min-h-12 w-full items-center gap-3 rounded-md px-3 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

<Sheet.Root bind:open>
	<Sheet.Trigger
		data-account-menu-trigger
		class="grid h-11 w-11 shrink-0 place-items-center rounded-full hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring md:hidden"
		aria-label={m.admin_user_menu({ name: user.name })}
	>
		<Avatar name={user.name} size="md" />
	</Sheet.Trigger>
	<Sheet.Content>
		<Sheet.Header>
			<Sheet.Title class="flex items-center gap-3">
				<Avatar name={user.name} size="md" />
				<span class="min-w-0 truncate">{user.name}</span>
			</Sheet.Title>
		</Sheet.Header>
		<Sheet.Body class="space-y-4 px-3">
			<div class="space-y-1">
				<a href={resolve('/')} target="_blank" rel="noopener noreferrer" class={rowClass}>
					<ExternalLink class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span class="flex-1">{m.admin_view_site()}</span>
					<span class="sr-only">({m.admin_opens_new_tab()})</span>
				</a>
				<a href={resolve('/(admin)/admin/profile')} class={rowClass} onclick={() => (open = false)}>
					<UserCircle class="h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
					<span class="flex-1">{m.cms_profile()}</span>
				</a>
			</div>

			<div role="group" aria-labelledby="account-menu-theme" class="space-y-1.5 px-3">
				<p id="account-menu-theme" class="text-xs font-medium text-muted-foreground">
					{m.admin_theme_toggle()}
				</p>
				<div class="grid grid-cols-3 gap-1 rounded-[var(--admin-radius-control)] bg-muted p-1">
					{#each themes as option (option.value)}
						<button
							type="button"
							aria-pressed={theme.preference === option.value}
							onclick={() => theme.set(option.value)}
							class={cn(
								'flex min-h-11 items-center justify-center gap-1.5 rounded-md px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
								theme.preference === option.value
									? 'bg-card font-medium text-foreground shadow-[var(--admin-shadow-card)]'
									: 'text-muted-foreground hover:text-foreground'
							)}
						>
							<option.icon class="h-4 w-4 shrink-0" aria-hidden="true" />
							{option.label()}
						</button>
					{/each}
				</div>
			</div>

			<div class="px-3">
				<AdminLocaleToggle variant="list" />
			</div>

			<div class="border-t border-border pt-2">
				<button
					type="button"
					class={cn(rowClass, 'text-destructive')}
					onclick={() => {
						open = false;
						onLogout();
					}}
				>
					<LogOut class="h-4 w-4 shrink-0" aria-hidden="true" />
					<span class="flex-1">{m.account_sign_out()}</span>
				</button>
			</div>
		</Sheet.Body>
	</Sheet.Content>
</Sheet.Root>
