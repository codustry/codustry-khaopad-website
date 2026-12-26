<script lang="ts" module>
	/**
	 * The admin's page width system: three widths, one gutter scale, one
	 * vertical rhythm. Pages reach it through the kit `Page`
	 * (`<Page width="narrow">`); a +page.svelte never renders PageShell or
	 * a hand-rolled `max-w-* mx-auto` column itself. The guard is
	 * src/lib/components/admin/page-layout.node.test.ts.
	 *
	 * ## The three widths (content column, gutters not included)
	 *
	 *   narrow   672px   single forms and settings, profile, detail sheets.
	 *                    About 75 characters a line, close to Polaris's
	 *                    662px narrow page. Every settings screen uses it.
	 *   default  1000px  editors and detail pages with a sidebar column
	 *                    (product, order, article): a 2/3 main column and
	 *                    a 22rem aside, Polaris's 998px default page.
	 *   wide     1400px  lists, tables, dashboards and reports.
	 *
	 * The values are tokens in src/app.css (`--admin-page-*`), next to the
	 * other admin kit tokens.
	 *
	 * ## Centred, and capped (supersedes the #195 left-anchored, fluid caps)
	 *
	 * The column is centred in the space beside the sidebar. Before, the
	 * shell hugged the sidebar and `default`/`wide` grew with the window,
	 * so the same admin showed a 672px column pinned left on one screen
	 * and a 1600px table on the next: on a 1920px monitor three settings
	 * pages had three different right edges. Shopify's admin centres every
	 * page at one of a few widths; the eye learns where content starts and
	 * every screen feels the same. A 1400px cap still gives a table about
	 * 85% of the area beside the sidebar at 1920px.
	 *
	 * ## Gutter and rhythm
	 *
	 * Gutter: 16px on phones, 24px from md (768px), 32px from lg (1024px).
	 * Top 20px (24px from md), bottom 32px. Header → first card 20px
	 * (24px from md, PageHeader); card → card `--admin-space-section`.
	 */
	export type PageWidth = 'narrow' | 'default' | 'wide';
	/**
	 * `form` and `full` are the pre-5.2 names, kept so pages outside this
	 * repo still compile. `form` = `narrow`, `full` = `wide`.
	 */
	export type ShellWidth = PageWidth | 'form' | 'full';

	const WIDTHS: Record<ShellWidth, string> = {
		narrow: 'max-w-[var(--admin-page-narrow)]',
		default: 'max-w-[var(--admin-page-default)]',
		wide: 'max-w-[var(--admin-page-wide)]',
		form: 'max-w-[var(--admin-page-narrow)]',
		full: 'max-w-[var(--admin-page-wide)]'
	};
	const NAMES: Record<ShellWidth, PageWidth> = {
		narrow: 'narrow',
		default: 'default',
		wide: 'wide',
		form: 'narrow',
		full: 'wide'
	};
</script>

<script lang="ts">
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	let {
		width = 'default',
		class: className = '',
		children
	}: {
		width?: ShellWidth;
		/** Extra classes on the content column (not the gutter). */
		class?: string;
		children: Snippet;
	} = $props();
</script>

<div
	class="w-full px-[var(--admin-page-gutter)] pb-[var(--admin-page-bottom)] pt-[var(--admin-page-top)]"
>
	<!-- `data-admin-page` lets scripts/admin-layout-audit.mjs check that
	     screens of one width agree on width and gutter. -->
	<div data-admin-page={NAMES[width]} class={cn('mx-auto w-full min-w-0', WIDTHS[width], className)}>
		{@render children()}
	</div>
</div>
