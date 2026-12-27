<script lang="ts">
	/**
	 * The single admin page header.
	 *
	 * Replaces 41 hand-rolled `<h1>` blocks that had settled into two
	 * competing weights — 16 pages `font-bold`, 12 `font-semibold` — with
	 * no rule for when to use which. This picks semibold: at 24px, bold
	 * reads as shouting in a dense tool, and semibold holds the hierarchy
	 * just as well against body text.
	 *
	 * Breadcrumbs are a prop rather than derived from the URL. Deriving
	 * them would need a path→label map that duplicates the nav registry
	 * and drifts from it; passing them keeps the label the page's own
	 * business, which matters when the crumb is a record title rather
	 * than a route segment.
	 */
	import { cn } from '$lib/utils';
	import { ArrowLeft, ChevronRight } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import type { Snippet } from 'svelte';
	// Same icon type `sidebar-nav.ts` uses for exactly the same icons.
	import type { LucideIcon } from '@lucide/svelte';

	export type Crumb = { label: string; href?: string };

	let {
		title,
		description,
		icon: Icon,
		breadcrumbs,
		backHref,
		backLabel,
		titleMeta,
		actions,
		class: className = ''
	}: {
		title: string;
		description?: string;
		icon?: LucideIcon;
		breadcrumbs?: Crumb[];
		/**
		 * One back link, shown as an arrow before the title (the Polaris
		 * rule: a back arrow replaces breadcrumbs for a depth of two).
		 * Already resolved by the caller.
		 */
		backHref?: string;
		/** Accessible name of the back link, e.g. "Articles". */
		backLabel?: string;
		/** Status badges beside the title. */
		titleMeta?: Snippet;
		/** Primary and secondary actions, rendered top-right. */
		actions?: Snippet;
		class?: string;
	} = $props();
</script>

<header class={cn('mb-[var(--admin-space-header)]', className)}>
	{#if breadcrumbs?.length}
		<!--
			`aria-label` distinguishes this nav from the sidebar nav; without
			it a screen reader announces two unlabelled "navigation" regions.
		-->
		<nav aria-label={m.admin_breadcrumb()} class="mb-2">
			<ol class="type-body ink-subdued flex flex-wrap items-center gap-1">
				{#each breadcrumbs as crumb, i (crumb.label + i)}
					<li class="flex items-center gap-1">
						{#if i > 0}
							<ChevronRight class="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
						{/if}
						{#if crumb.href && i < breadcrumbs.length - 1}
							<!--
								The caller passes an already-resolved path — this
								component cannot resolve() a route it does not know at
								compile time, and doing so here would double-resolve.
							-->
							<a
								href={crumb.href}
								class="rounded-sm hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2"
							>
								{crumb.label}
							</a>
						{:else}
							<!-- The last crumb is the current page: not a link, and marked so. -->
							<span aria-current="page" class="text-foreground">{crumb.label}</span>
						{/if}
					</li>
				{/each}
			</ol>
		</nav>
	{/if}

	<div class="flex flex-wrap items-start justify-between gap-x-3 gap-y-3">
		<!-- min width: on a phone a long title wraps the actions onto their own row instead of shrinking to nothing. -->
		<div class="flex min-w-[min(100%,12rem)] flex-1 items-start gap-2">
			{#if backHref}
				<a
					href={backHref}
					class="-my-1.5 -ml-3 grid h-11 w-11 shrink-0 place-items-center rounded-md md:my-0 md:-ml-1 md:mt-0.5 md:h-8 md:w-8 text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring lg:mt-0"
					aria-label={backLabel ? m.admin_back_to({ label: backLabel }) : m.admin_back()}
					title={backLabel ? m.admin_back_to({ label: backLabel }) : m.admin_back()}
				>
					<ArrowLeft class="h-4 w-4" aria-hidden="true" />
				</a>
			{/if}
			{#if Icon}
				<!-- Optional and hidden below sm, where it pushed the description in by 36px (X17). -->
				<Icon class="mt-0.5 hidden h-6 w-6 shrink-0 text-muted-foreground sm:block" aria-hidden="true" />
			{/if}
			<div class="min-w-0 flex-1">
				<div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
					<!-- Three lines at most on a phone, so a very long product name does
					     not push the first field off the screen; the full name is the
					     tooltip and sits in the form below. -->
					<h1 class="type-title line-clamp-3 min-w-0 break-words md:line-clamp-none" title={title}>{title}</h1>
					{#if titleMeta}
						<div class="flex flex-wrap items-center gap-1.5">{@render titleMeta()}</div>
					{/if}
				</div>
				{#if description}
					<p class="type-body ink-subdued mt-1">{description}</p>
				{/if}
			</div>
		</div>

		{#if actions}
			<div class="flex shrink-0 flex-wrap items-center gap-2">
				{@render actions()}
			</div>
		{/if}
	</div>
</header>
