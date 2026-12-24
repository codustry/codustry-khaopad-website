<script lang="ts">
	/**
	 * An admin page: the shell (width, padding) and the header (back link,
	 * title, status badges, actions) in one component, so pages stop
	 * composing PageShell + PageHeader by hand.
	 *
	 * ## Actions (Polaris page rules)
	 *
	 * - One `primaryAction`: the solid button, top right.
	 * - Up to three `secondaryActions` as outline buttons. Any beyond three
	 *   go into the "More actions" menu, and below `sm` all of them do, so
	 *   the header never wraps into a wall of buttons on a phone.
	 * - `moreActions` always live in the menu. Destructive actions go here
	 *   with `tone: 'critical'`; they never render as a solid red header
	 *   button (AUDIT X8).
	 * - No actions at the bottom of the page. Save lives in the header and
	 *   in the SaveBar, which are the same action (`form` on the action
	 *   submits the page's form by id).
	 *
	 * PageShell and PageHeader stay exported for pages not yet migrated.
	 */
	import { ExternalLink } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';
	import PageShell, { type ShellWidth } from './PageShell.svelte';
	import PageHeader, { type Crumb } from './PageHeader.svelte';
	import ActionMenu, { type MenuAction } from './ActionMenu.svelte';
	import type { Snippet } from 'svelte';

	type PrimaryAction = MenuAction & {
		/** Shows the saving label and disables the button. */
		loading?: boolean;
		loadingLabel?: string;
	};

	const MAX_SECONDARY = 3;

	let {
		title,
		description,
		width = 'default',
		backHref,
		backLabel,
		breadcrumbs,
		titleMeta,
		primaryAction,
		secondaryActions = [],
		moreActions = [],
		banner,
		class: className = '',
		children
	}: {
		title: string;
		description?: string;
		width?: ShellWidth;
		backHref?: string;
		backLabel?: string;
		/** Only for a depth of three or more; otherwise use `backHref`. */
		breadcrumbs?: Crumb[];
		titleMeta?: Snippet;
		primaryAction?: PrimaryAction;
		secondaryActions?: MenuAction[];
		moreActions?: MenuAction[];
		/** Page-level banner above the content (supplemental-start). */
		banner?: Snippet;
		class?: string;
		children: Snippet;
	} = $props();

	const visibleSecondary = $derived(secondaryActions.slice(0, MAX_SECONDARY));
	const overflow = $derived([...secondaryActions.slice(MAX_SECONDARY), ...moreActions]);
	/** Below `sm`: every secondary action folds into the menu. */
	const mobileMenu = $derived([...secondaryActions, ...moreActions]);
	const hasActions = $derived(
		Boolean(primaryAction) || secondaryActions.length > 0 || moreActions.length > 0
	);
</script>

{#snippet actionButton(action: MenuAction, variant: 'default' | 'outline', loading = false, loadingLabel = '')}
	{@const Icon = action.icon}
	{#if action.href}
		<Button
			href={action.href}
			{variant}
			target={action.external ? '_blank' : undefined}
			rel={action.external ? 'noopener noreferrer' : undefined}
			aria-disabled={action.disabled ? 'true' : undefined}
		>
			{#if Icon}<Icon aria-hidden="true" />{/if}
			{action.label}
			{#if action.external}<ExternalLink class="opacity-70" aria-hidden="true" />{/if}
		</Button>
	{:else}
		<Button
			type={action.form ? 'submit' : 'button'}
			form={action.form}
			formaction={action.formaction}
			{variant}
			disabled={action.disabled || loading}
			onclick={action.onSelect}
			class={action.tone === 'critical' ? 'text-destructive' : ''}
		>
			{#if Icon}<Icon aria-hidden="true" />{/if}
			{loading && loadingLabel ? loadingLabel : action.label}
		</Button>
	{/if}
{/snippet}

<PageShell {width} class={className}>
	<PageHeader {title} {description} {backHref} {backLabel} {breadcrumbs} {titleMeta}>
		{#snippet actions()}
			{#if hasActions}
				{#if visibleSecondary.length}
					<div class="hidden items-center gap-2 sm:flex">
						{#each visibleSecondary as action (action.label)}
							{@render actionButton(action, 'outline')}
						{/each}
					</div>
				{/if}
				{#if overflow.length}
					<div class="hidden sm:block">
						<ActionMenu items={overflow} label={m.admin_more_actions()} />
					</div>
				{/if}
				{#if mobileMenu.length}
					<div class="sm:hidden">
						<ActionMenu items={mobileMenu} label={m.admin_more_actions()} iconOnly />
					</div>
				{/if}
				{#if primaryAction}
					{@render actionButton(
						primaryAction,
						'default',
						primaryAction.loading,
						primaryAction.loadingLabel
					)}
				{/if}
			{/if}
		{/snippet}
	</PageHeader>

	{#if banner}
		<div class="mb-5">{@render banner()}</div>
	{/if}

	{@render children()}
</PageShell>
