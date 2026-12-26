<script lang="ts">
	/**
	 * Previous / next links for offset-paginated lists. Hrefs are relative
	 * (`?…&page=n`), so every other query parameter is preserved.
	 */
	import * as m from '$lib/paraglide/messages';
	import { page as pageState } from '$app/state';
	import { pageHref } from '$lib/pagination';

	let {
		page,
		totalPages,
		class: className = ''
	}: { page: number; totalPages: number; class?: string } = $props();

	const search = $derived(pageState.url.searchParams.toString());
	const linkClass =
		'inline-flex min-h-11 items-center rounded-md border border-border px-4 text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
</script>

{#if totalPages > 1}
	<nav aria-label={m.pagination_label()} class="flex items-center justify-between gap-4 {className}">
		<div>
			{#if page > 1}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
				<a href={pageHref(search, page - 1)} rel="prev" class={linkClass}>← {m.pagination_prev()}</a>
			{/if}
		</div>
		<p class="text-sm text-muted-foreground">
			{m.pagination_page_of({ page: String(page), total: String(totalPages) })}
		</p>
		<div>
			{#if page < totalPages}
				<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- relative query-only href on the current route -->
				<a href={pageHref(search, page + 1)} rel="next" class={linkClass}>{m.pagination_next()} →</a>
			{/if}
		</div>
	</nav>
{/if}
