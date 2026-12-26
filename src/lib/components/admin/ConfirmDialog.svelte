<script lang="ts">
	/**
	 * A modal confirmation: title, optional body, Cancel and Confirm.
	 *
	 * `role="alertdialog"` with #239's `focusTrap` (Tab stays inside,
	 * Escape cancels, focus returns to the opener). Destructive confirms
	 * focus Cancel first, so a stray Enter does not delete anything, and
	 * should name the object: "Delete “Canvas Tote Bag”?".
	 *
	 * Rendered in place rather than portalled to <body>, so it stays inside
	 * `[data-surface="admin"]` and keeps the admin tokens.
	 *
	 * Use it declaratively (`bind:open`) or through `confirmAction()`,
	 * which the layout's `ConfirmHost` renders with this component.
	 */
	import { focusTrap } from './focus-trap';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';

	let {
		open = $bindable(false),
		title,
		body,
		confirmLabel,
		cancelLabel,
		tone = 'default',
		onConfirm,
		onCancel
	}: {
		open?: boolean;
		title: string;
		body?: string;
		confirmLabel?: string;
		cancelLabel?: string;
		tone?: 'default' | 'critical';
		onConfirm?: () => void;
		onCancel?: () => void;
	} = $props();

	const uid = $props.id();

	function cancel() {
		open = false;
		onCancel?.();
	}

	function confirm() {
		open = false;
		onConfirm?.();
	}
</script>

{#if open}
	<div class="fixed inset-0 z-[70] flex items-end justify-center p-4 sm:items-center">
		<div class="absolute inset-0 bg-black/40" aria-hidden="true" onclick={cancel}></div>
		<div
			role="alertdialog"
			aria-modal="true"
			aria-labelledby={`${uid}-title`}
			aria-describedby={body ? `${uid}-body` : undefined}
			class="relative w-full max-w-md rounded-[var(--admin-radius-card)] border border-border bg-popover text-popover-foreground shadow-[var(--admin-shadow-overlay)]"
			use:focusTrap={{ onEscape: cancel }}
		>
			<div class="space-y-2 p-5">
				<h2 id={`${uid}-title`} class="text-base font-semibold">{title}</h2>
				{#if body}
					<p id={`${uid}-body`} class="text-sm text-muted-foreground">{body}</p>
				{/if}
			</div>
			<div class="flex flex-col-reverse gap-2 border-t border-border px-5 py-3 sm:flex-row sm:justify-end">
				<Button
					type="button"
					variant="outline"
					onclick={cancel}
					data-autofocus={tone === 'critical' ? '' : undefined}
				>
					{cancelLabel ?? m.admin_cancel()}
				</Button>
				<Button
					type="button"
					variant={tone === 'critical' ? 'destructive' : 'default'}
					onclick={confirm}
					data-autofocus={tone === 'critical' ? undefined : ''}
				>
					{confirmLabel ?? (tone === 'critical' ? m.cms_delete() : m.admin_confirm())}
				</Button>
			</div>
		</div>
	</div>
{/if}
