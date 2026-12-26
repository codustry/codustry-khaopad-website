<script lang="ts">
	/**
	 * v3.4 federation editor — pick products + refKind to attach to an
	 * article. Submits as `refs[]=productId:refKind` form values so the
	 * server action parses without any JSON dance.
	 *
	 * Ships as a compact section in the article editor. When the shop
	 * plugin isn't enabled, productChoices arrives empty and the whole
	 * section shows a friendly disabled state.
	 */
	import { enhance } from '$app/forms';
	import { Save } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import Card from './Card.svelte';
	import Section from './CardSection.svelte';
	import Select from './Select.svelte';
	import * as m from '$lib/paraglide/messages';

	type RefKind = 'featured' | 'mentioned' | 'promoted';
	type ProductChoice = { id: string; title: string; slug: string };

	let {
		currentRefs,
		productChoices,
	}: {
		currentRefs: Array<{ productId: string; refKind: RefKind }>;
		productChoices: ProductChoice[];
	} = $props();

	// Build a local editable state: for each product, remember which
	// ref kind (if any) is currently selected. 'none' means unlinked.
	type Selection = 'none' | RefKind;
	const initial = $derived(
		new Map<string, Selection>(
			productChoices.map((p) => {
				const existing = currentRefs.find((r) => r.productId === p.id);
				return [p.id, (existing?.refKind ?? 'none') as Selection];
			}),
		),
	);
	// Writable $derived: reads through to `initial` (so a route nav
	// resets the editor to the new article's refs) but stays locally
	// assignable when the user picks a kind. Replaces the older
	// $state + $effect pair, which did the same thing less directly and
	// re-ran on every dependency change.
	let selection = $derived(new Map(initial));
	let submitting = $state(false);

	function setKind(productId: string, kind: Selection) {
		// Copy-then-assign rather than mutating in place: `selection` is a
		// $derived, so reassignment is what marks it dirty. The copy is a
		// plain Map because it's a throwaway that never itself needs to be
		// reactive — the assignment on the next line is the reactive step.
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local throwaway; reactivity comes from reassigning the $derived below
		const next = new Map(selection);
		next.set(productId, kind);
		selection = next;
	}
</script>

<!--
	A kit Card with a divided list: one row per product, the kind picker a
	kit Select (16px text on phones, so iOS does not zoom). Save is an
	outline button: the editor's own Save stays the page's one primary.
-->
<Card title={m.admin_related_products()} flush>
	{#if productChoices.length === 0}
		<Section>
			<p class="type-body ink-subdued">{m.admin_related_products_empty()}</p>
		</Section>
	{:else}
		<form
			method="POST"
			action="?/saveProductRefs"
			use:enhance={() => {
				submitting = true;
				return async ({ update }) => {
					await update({ reset: false });
					submitting = false;
				};
			}}
		>
			<!-- Submit one hidden input per non-'none' selection -->
			{#each Array.from(selection.entries()) as [productId, kind] (productId)}
				{#if kind !== 'none'}
					<input type="hidden" name="refs" value="{productId}:{kind}" />
				{/if}
			{/each}

			<ul class="divide-y divide-border border-b border-border">
				{#each productChoices as product (product.id)}
					{@const currentKind = selection.get(product.id) ?? 'none'}
					{@const selectId = `related-${product.id}`}
					<li
						class="flex min-h-[var(--admin-row-h)] flex-wrap items-center gap-x-3 gap-y-1 px-[var(--admin-space-card)] py-2"
					>
						<label for={selectId} class="min-w-0 flex-1">
							<span class="type-label block truncate">{product.title}</span>
							<span class="type-help ink-subdued block truncate font-mono">{product.slug}</span>
						</label>
						<Select
							id={selectId}
							value={currentKind}
							onchange={(e: Event) =>
								setKind(product.id, (e.currentTarget as HTMLSelectElement).value as Selection)}
							disabled={submitting}
							class="w-40 shrink-0"
						>
							<option value="none">—</option>
							<option value="featured">{m.admin_related_kind_featured()}</option>
							<option value="mentioned">{m.admin_related_kind_mentioned()}</option>
							<option value="promoted">{m.admin_related_kind_promoted()}</option>
						</Select>
					</li>
				{/each}
			</ul>

			<Section>
				<p class="type-help ink-subdued">
					<strong>{m.admin_related_kind_featured()}</strong> = {m.admin_related_featured_help()} ·
					<strong>{m.admin_related_kind_mentioned()}</strong> = {m.admin_related_mentioned_help()} ·
					<strong>{m.admin_related_kind_promoted()}</strong> = {m.admin_related_promoted_help()}
					{m.admin_related_cards_note()}
				</p>
				<p class="type-help ink-subdued">
					<!-- &lbrace;/&rbrace; entities rather than {'{'} mustaches: Svelte
					     treats a bare { as an expression delimiter, and the entity
					     form renders identically without a useless interpolation. -->
					{m.admin_related_tip_before()}
					<code>:::product&lbrace;slug=your-product&rbrace;</code>
					{m.admin_related_tip_after()}
				</p>
				<div class="flex justify-end">
					<Button type="submit" variant="outline" disabled={submitting}>
						<Save aria-hidden="true" />
						{submitting ? m.admin_related_saving() : m.admin_related_save()}
					</Button>
				</div>
			</Section>
		</form>
	{/if}
</Card>
