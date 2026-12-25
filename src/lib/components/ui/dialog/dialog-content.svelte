<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	/**
	 * Sizes. `fullscreen` fills a phone screen (fulfil / refund flows) and
	 * becomes a large centred dialog from `sm` up. Every size docks to the
	 * bottom of the screen on phones, where the thumb is.
	 */
	export const dialogContentVariants = tv({
		base: 'fixed inset-x-0 bottom-0 flex max-h-[90dvh] w-full flex-col rounded-t-[var(--admin-radius-card)] border border-border bg-popover text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none transition-[opacity,translate] duration-150 ease-out starting:translate-y-4 starting:opacity-0 motion-reduce:transition-none sm:inset-x-auto sm:bottom-auto sm:left-1/2 sm:top-1/2 sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-[var(--admin-radius-card)] sm:starting:translate-y-[-48%]',
		variants: {
			size: {
				sm: 'sm:max-w-sm',
				md: 'sm:max-w-lg',
				lg: 'sm:max-w-2xl',
				fullscreen:
					'top-0 max-h-dvh rounded-none sm:top-1/2 sm:max-h-[90dvh] sm:max-w-3xl sm:rounded-[var(--admin-radius-card)]'
			}
		},
		defaultVariants: { size: 'md' }
	});

	export type DialogSize = VariantProps<typeof dialogContentVariants>['size'];
</script>

<script lang="ts">
	import { Dialog as DialogPrimitive, type WithoutChildrenOrChild } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';
	import DialogOverlay from './dialog-overlay.svelte';

	let {
		ref = $bindable(null),
		class: className,
		size = 'md',
		showClose = true,
		portalProps,
		onOpenAutoFocus,
		children,
		...restProps
	}: WithoutChildrenOrChild<DialogPrimitive.ContentProps> & {
		size?: DialogSize;
		/** Corner ✕ button. The title row should leave room for it. */
		showClose?: boolean;
		portalProps?: DialogPrimitive.PortalProps;
		children: Snippet;
	} = $props();
</script>

<!--
	bits-ui owns the modal mechanics: focus moves in on open and back to
	the trigger on close, Tab is trapped, Escape and outside clicks close,
	body scroll is locked, and the rest of the page is hidden from
	assistive tech while open.
-->
<DialogPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<DialogOverlay />
	<DialogPrimitive.Content
		bind:ref
		data-slot="dialog-content"
		class={cn(dialogContentVariants({ size }), OVERLAY_Z.dialog, className)}
		onOpenAutoFocus={(e) => {
			onOpenAutoFocus?.(e);
			if (e.defaultPrevented) return;
			// Same convention as the focusTrap action: an element marked
			// `data-autofocus` wins over "first tabbable".
			const preferred = ref?.querySelector<HTMLElement>('[data-autofocus]');
			if (preferred) {
				e.preventDefault();
				preferred.focus();
			}
		}}
		{...restProps}
	>
		{@render children?.()}
		{#if showClose}
			<DialogPrimitive.Close
				class="absolute right-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:w-8"
			>
				<X class="h-4 w-4" aria-hidden="true" />
				<span class="sr-only">{m.admin_close()}</span>
			</DialogPrimitive.Close>
		{/if}
	</DialogPrimitive.Content>
</DialogPrimitive.Portal>
