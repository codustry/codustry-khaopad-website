<script lang="ts">
	/**
	 * A page- or card-level message: info, success, attention or critical.
	 *
	 * `critical` renders as `role="alert"` (it interrupts, consistent with
	 * the form-error rule from #239); the others are `role="status"`.
	 */
	import { CircleAlert, CircleCheck, Info, TriangleAlert, X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import type { Snippet } from 'svelte';

	type Tone = 'info' | 'success' | 'attention' | 'critical';

	let {
		tone = 'info',
		title,
		onDismiss,
		action,
		class: className = '',
		children
	}: {
		tone?: Tone;
		title?: string;
		onDismiss?: () => void;
		action?: Snippet;
		class?: string;
		children?: Snippet;
	} = $props();

	const STYLES: Record<Tone, string> = {
		info: 'border-[color:var(--admin-info)]/30 bg-[color:var(--admin-info-subdued)] text-[color:var(--admin-info-text)]',
		success:
			'border-[color:var(--admin-success)]/30 bg-[color:var(--admin-success-subdued)] text-[color:var(--admin-success-text)]',
		attention:
			'border-[color:var(--admin-attention)]/40 bg-[color:var(--admin-attention-subdued)] text-[color:var(--admin-attention-text)]',
		critical:
			'border-[color:var(--admin-critical)]/30 bg-[color:var(--admin-critical-subdued)] text-[color:var(--admin-critical-text)]'
	};
	const ICONS = { info: Info, success: CircleCheck, attention: TriangleAlert, critical: CircleAlert };
	const Icon = $derived(ICONS[tone]);
</script>

<div
	role={tone === 'critical' ? 'alert' : 'status'}
	class={cn(
		'type-body flex items-start gap-3 rounded-[var(--admin-radius-card)] border px-4 py-3',
		STYLES[tone],
		className
	)}
>
	<Icon class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
	<div class="min-w-0 flex-1 space-y-1">
		{#if title}<p class="font-semibold">{title}</p>{/if}
		{#if children}<div class="text-foreground/90">{@render children()}</div>{/if}
		{#if action}<div class="pt-1">{@render action()}</div>{/if}
	</div>
	{#if onDismiss}
		<button
			type="button"
			onclick={onDismiss}
			class="-m-1 grid h-7 w-7 shrink-0 place-items-center rounded-md hover:bg-black/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			aria-label={m.admin_dismiss()}
		>
			<X class="h-4 w-4" aria-hidden="true" />
		</button>
	{/if}
</div>
