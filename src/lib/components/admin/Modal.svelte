<script lang="ts">
	/**
	 * A modal dialog for a small form: title, body, footer.
	 *
	 * Built on the bits-ui Dialog primitive (`$lib/components/ui/dialog`),
	 * which owns the mechanics: focus moves in on open and returns to the
	 * opener on close, Tab is trapped, Escape and the backdrop close it,
	 * page scroll is locked and the rest of the page is inert for
	 * assistive tech. Content is portalled into `[data-surface="admin"]`
	 * so it keeps the admin tokens. On phones it docks to the bottom.
	 *
	 * Used for "Edit in a modal" screens (categories, tags) instead of
	 * swapping a table row for an inline form. New code can use the
	 * primitive directly for more control (sizes, a trigger, no footer).
	 */
	import * as Dialog from '$lib/components/ui/dialog';
	import type { Snippet } from 'svelte';

	let {
		open = $bindable(false),
		title,
		description,
		onClose,
		children,
		footer
	}: {
		open?: boolean;
		title: string;
		description?: string;
		onClose?: () => void;
		children: Snippet;
		footer?: Snippet;
	} = $props();

	let contentEl = $state<HTMLElement | null>(null);
</script>

<Dialog.Root
	bind:open
	onOpenChange={(next) => {
		if (!next) onClose?.();
	}}
>
	<Dialog.Content
		size="md"
		bind:ref={contentEl}
		onOpenAutoFocus={(e) => {
			// A form modal opens on its first field, not on a tab or the
			// close button (unless something is marked data-autofocus).
			const root = contentEl;
			if (!root || root.querySelector('[data-autofocus]')) return;
			const field = root.querySelector<HTMLElement>(
				'input:not([type=hidden]):not([disabled]), select:not([disabled]), textarea:not([disabled])'
			);
			if (field && field.getClientRects().length > 0) {
				e.preventDefault();
				field.focus();
			}
		}}
	>
		<Dialog.Header>
			<Dialog.Title>{title}</Dialog.Title>
			{#if description}
				<Dialog.Description>{description}</Dialog.Description>
			{/if}
		</Dialog.Header>
		<Dialog.Body class="space-y-4">
			{@render children()}
		</Dialog.Body>
		{#if footer}
			<Dialog.Footer>
				{@render footer()}
			</Dialog.Footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
