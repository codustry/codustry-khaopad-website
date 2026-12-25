<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import { cn } from '$lib/utils';
	import { OVERLAY_Z } from '../portal-target';

	let {
		ref = $bindable(null),
		class: className,
		...restProps
	}: DialogPrimitive.OverlayProps = $props();
</script>

<DialogPrimitive.Overlay
	bind:ref
	data-slot="dialog-overlay"
	class={cn(
		'fixed inset-0 bg-black/40 transition-opacity duration-150 starting:opacity-0 motion-reduce:transition-none',
		OVERLAY_Z.dialog,
		className
	)}
	{...restProps}
/>
