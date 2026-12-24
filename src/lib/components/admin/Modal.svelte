<script lang="ts">
	/**
	 * A modal dialog for a small form: title, body, footer.
	 *
	 * Same mechanics as ConfirmDialog (#239's `focusTrap`: Tab stays
	 * inside, Escape closes, focus returns to the opener), rendered in place
	 * so it stays inside `[data-surface="admin"]` and keeps the admin tokens.
	 * On phones it docks to the bottom of the screen.
	 *
	 * Used for "Edit in a modal" screens (categories, tags) instead of
	 * swapping a table row for an inline form.
	 */
	import { focusTrap } from './focus-trap';
	import { X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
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

	const uid = $props.id();

	function close() {
		open = false;
		onClose?.();
	}
</script>

{#if open}
	<div class="fixed inset-0 z-[60] flex items-end justify-center sm:items-center sm:p-4">
		<div class="absolute inset-0 bg-black/40" aria-hidden="true" onclick={close}></div>
		<div
			role="dialog"
			aria-modal="true"
			aria-labelledby={`${uid}-title`}
			aria-describedby={description ? `${uid}-desc` : undefined}
			class="relative flex max-h-[90dvh] w-full max-w-lg flex-col rounded-t-[var(--admin-radius-card)] border border-border bg-popover text-popover-foreground shadow-[var(--admin-shadow-overlay)] sm:rounded-[var(--admin-radius-card)]"
			use:focusTrap={{ onEscape: close }}
		>
			<header class="flex items-start justify-between gap-3 border-b border-border px-5 py-4">
				<div class="min-w-0">
					<h2 id={`${uid}-title`} class="text-base font-semibold">{title}</h2>
					{#if description}
						<p id={`${uid}-desc`} class="mt-1 text-sm text-muted-foreground">{description}</p>
					{/if}
				</div>
				<button
					type="button"
					onclick={close}
					aria-label={m.admin_cancel()}
					class="-mr-2 -mt-1 grid h-9 w-9 shrink-0 place-items-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				>
					<X class="h-4 w-4" aria-hidden="true" />
				</button>
			</header>
			<div class="min-h-0 flex-1 space-y-4 overflow-y-auto px-5 py-4">
				{@render children()}
			</div>
			{#if footer}
				<footer
					class="flex flex-col-reverse gap-2 border-t border-border px-5 py-3 sm:flex-row sm:justify-end"
				>
					{@render footer()}
				</footer>
			{/if}
		</div>
	</div>
{/if}
