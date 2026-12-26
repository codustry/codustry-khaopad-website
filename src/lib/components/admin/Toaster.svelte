<script lang="ts">
	/**
	 * Renders `toaster.items`. Mounted once in the admin layout.
	 *
	 * Bottom-centre on phones (thumb reach, clear of the top bar),
	 * top-centre from `sm` up, as in the Shopify admin. The live regions
	 * exist before any toast does, so the first message is announced.
	 */
	import { CircleAlert, CircleCheck, Info, X } from '@lucide/svelte';
	import * as m from '$lib/paraglide/messages';
	import { cn } from '$lib/utils';
	import { toaster, type ToastItem } from './toast.svelte';

	const ICONS = { success: CircleCheck, error: CircleAlert, info: Info };

	const polite = $derived(toaster.items.filter((t) => t.tone !== 'error'));
	const assertive = $derived(toaster.items.filter((t) => t.tone === 'error'));
</script>

{#snippet item(t: ToastItem)}
	{@const Icon = ICONS[t.tone]}
	<div
		class={cn(
			'pointer-events-auto flex w-full max-w-md items-center gap-3 rounded-[var(--admin-radius-control)] px-4 py-3 text-sm shadow-[var(--admin-shadow-overlay)]',
			t.tone === 'error'
				? 'bg-destructive text-destructive-foreground'
				: 'bg-foreground text-background'
		)}
		role="group"
		onmouseenter={() => toaster.pause(t.id)}
		onmouseleave={() => toaster.resume(t.id)}
		onfocusin={() => toaster.pause(t.id)}
		onfocusout={() => toaster.resume(t.id)}
	>
		<Icon class="h-4 w-4 shrink-0" aria-hidden="true" />
		<p class="min-w-0 flex-1">{t.message}</p>
		{#if t.action}
			<button
				type="button"
				class="shrink-0 rounded-md px-2 py-1 font-semibold underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
				onclick={() => {
					t.action?.onClick();
					toaster.dismiss(t.id);
				}}
			>
				{t.action.label}
			</button>
		{/if}
		<button
			type="button"
			class="-mr-1 grid h-7 w-7 shrink-0 place-items-center rounded-md opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-current"
			aria-label={m.admin_dismiss()}
			onclick={() => toaster.dismiss(t.id)}
		>
			<X class="h-4 w-4" aria-hidden="true" />
		</button>
	</div>
{/snippet}

<div
	class="pointer-events-none fixed inset-x-0 bottom-[calc(1rem+var(--admin-tabbar-h,0px))] z-[80] flex flex-col items-center gap-2 px-4 pb-[env(safe-area-inset-bottom)] sm:bottom-auto sm:top-16"
>
	<div role="status" aria-live="polite" class="flex w-full flex-col items-center gap-2">
		{#each polite as t (t.id)}{@render item(t)}{/each}
	</div>
	<div role="alert" aria-live="assertive" class="flex w-full flex-col items-center gap-2">
		{#each assertive as t (t.id)}{@render item(t)}{/each}
	</div>
</div>
