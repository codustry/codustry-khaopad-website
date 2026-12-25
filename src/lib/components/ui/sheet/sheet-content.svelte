<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	/**
	 * `side="auto"` (default) is the admin's phone-first sheet: a bottom
	 * sheet below `sm` (thumb reach, like the native apps) and a right-hand
	 * panel from `sm` up (filters, media details, quick view).
	 */
	export const sheetVariants = tv({
		base: 'fixed flex flex-col gap-0 border-border bg-popover text-popover-foreground shadow-[var(--admin-shadow-overlay)] outline-none transition-[opacity,translate] duration-150 ease-out starting:opacity-0 motion-reduce:transition-none',
		variants: {
			side: {
				right:
					'inset-y-0 right-0 h-full w-full max-w-md border-l pr-[env(safe-area-inset-right)] starting:translate-x-8',
				left: 'inset-y-0 left-0 h-full w-full max-w-md border-r pl-[env(safe-area-inset-left)] starting:-translate-x-8',
				bottom:
					'inset-x-0 bottom-0 max-h-[90dvh] rounded-t-[var(--admin-radius-card)] border-t pb-[env(safe-area-inset-bottom)] starting:translate-y-8',
				auto: 'inset-x-0 bottom-0 max-h-[90dvh] rounded-t-[var(--admin-radius-card)] border-t pb-[env(safe-area-inset-bottom)] starting:translate-y-8 sm:inset-x-auto sm:inset-y-0 sm:right-0 sm:h-full sm:max-h-none sm:w-full sm:max-w-md sm:rounded-none sm:border-l sm:border-t-0 sm:pb-0 sm:starting:translate-x-8 sm:starting:translate-y-0'
			}
		},
		defaultVariants: { side: 'auto' }
	});

	export type SheetSide = VariantProps<typeof sheetVariants>['side'];
</script>

<script lang="ts">
	import { Dialog as SheetPrimitive, type WithoutChildrenOrChild } from 'bits-ui';
	import type { Snippet } from 'svelte';
	import { X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z, overlayPortalTarget } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		side = 'auto',
		showClose = true,
		portalProps,
		children,
		...restProps
	}: WithoutChildrenOrChild<SheetPrimitive.ContentProps> & {
		side?: SheetSide;
		showClose?: boolean;
		portalProps?: SheetPrimitive.PortalProps;
		children: Snippet;
	} = $props();
</script>

<!-- A sheet is a dialog that slides from an edge: same focus and ARIA rules. -->
<SheetPrimitive.Portal to={overlayPortalTarget()} {...portalProps}>
	<SheetPrimitive.Overlay
		data-slot="sheet-overlay"
		class={cn(
			'fixed inset-0 bg-black/40 transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
			OVERLAY_Z.sheet
		)}
	/>
	<SheetPrimitive.Content
		bind:ref
		data-slot="sheet-content"
		data-side={side}
		class={cn(sheetVariants({ side }), OVERLAY_Z.sheet, className)}
		{...restProps}
	>
		{#if side === 'bottom' || side === 'auto'}
			<!-- Grab handle: a visual cue on phones only, not a control. -->
			<div
				class={cn(
					'mx-auto mt-2 h-1 w-10 shrink-0 rounded-full bg-border',
					side === 'auto' && 'sm:hidden'
				)}
				aria-hidden="true"
			></div>
		{/if}
		{@render children?.()}
		{#if showClose}
			<SheetPrimitive.Close
				class="absolute right-3 top-3 inline-flex h-11 w-11 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-8 sm:w-8"
			>
				<X class="h-4 w-4" aria-hidden="true" />
				<span class="sr-only">{m.admin_close()}</span>
			</SheetPrimitive.Close>
		{/if}
	</SheetPrimitive.Content>
</SheetPrimitive.Portal>
