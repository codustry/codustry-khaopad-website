<script lang="ts" module>
	import type { LucideIcon } from '@lucide/svelte';

	/**
	 * One entry in a menu or a page header. Either a link (`href`) or a
	 * callback (`onSelect`). `form` turns it into a submit button for that
	 * form id, so a header action can submit a form that lives elsewhere on
	 * the page (the same mechanism SaveBar's `formId` uses).
	 */
	export type MenuAction = {
		label: string;
		href?: string;
		onSelect?: () => void;
		/** Submit the form with this id. */
		form?: string;
		/** Server action for `form` submits, e.g. "?/delete". */
		formaction?: string;
		icon?: LucideIcon;
		/** Destructive: red text. Never a solid red button (X8). */
		tone?: 'critical';
		disabled?: boolean;
		/** Opens in a new tab with an external-link hint. */
		external?: boolean;
	};
</script>

<script lang="ts">
	/**
	 * A menu button: "More actions", the user menu, the locale menu.
	 *
	 * Hand-rolled rather than bits-ui's DropdownMenu because that portals
	 * its content to <body>, outside `[data-surface="admin"]`, where the
	 * admin tokens do not apply. Rendering in place keeps the menu on the
	 * admin palette and inside the page's focus order.
	 *
	 * Keyboard: Enter/Space/ArrowDown on the trigger opens and focuses the
	 * first item; ArrowUp/ArrowDown/Home/End move; Escape closes and
	 * returns focus to the trigger; Tab closes and moves on.
	 */
	import { ExternalLink, Ellipsis } from '@lucide/svelte';
	import { cn } from '$lib/utils';
	import { buttonVariants, type ButtonSize, type ButtonVariant } from '$lib/components/ui/button';
	import { tick, type Snippet } from 'svelte';

	let {
		items,
		label,
		iconOnly = false,
		variant = 'outline',
		size = 'default',
		align = 'end',
		placement = 'bottom',
		trigger,
		triggerClass = '',
		menuClass = ''
	}: {
		items: MenuAction[];
		/** Accessible name and visible text of the trigger. */
		label: string;
		/** Show only the ⋯ icon; `label` stays the accessible name. */
		iconOnly?: boolean;
		variant?: ButtonVariant;
		size?: ButtonSize;
		align?: 'start' | 'end';
		placement?: 'bottom' | 'top';
		/** Custom trigger content (e.g. avatar + name). */
		trigger?: Snippet;
		triggerClass?: string;
		menuClass?: string;
	} = $props();

	let open = $state(false);
	let root = $state<HTMLElement | null>(null);
	let button = $state<HTMLButtonElement | null>(null);
	let menu = $state<HTMLElement | null>(null);
	const uid = $props.id();

	function menuItems(): HTMLElement[] {
		return Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? []);
	}

	async function show(focus: 'first' | 'last' = 'first') {
		open = true;
		await tick();
		const list = menuItems();
		(focus === 'first' ? list[0] : list[list.length - 1])?.focus();
	}

	function hide(restore = true) {
		open = false;
		if (restore) button?.focus();
	}

	function onTriggerKeydown(event: KeyboardEvent) {
		if (event.key === 'ArrowDown') {
			event.preventDefault();
			show('first');
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			show('last');
		}
	}

	function onMenuKeydown(event: KeyboardEvent) {
		const list = menuItems();
		const i = list.indexOf(document.activeElement as HTMLElement);
		if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			hide();
		} else if (event.key === 'ArrowDown') {
			event.preventDefault();
			list[(i + 1) % list.length]?.focus();
		} else if (event.key === 'ArrowUp') {
			event.preventDefault();
			list[(i - 1 + list.length) % list.length]?.focus();
		} else if (event.key === 'Home') {
			event.preventDefault();
			list[0]?.focus();
		} else if (event.key === 'End') {
			event.preventDefault();
			list[list.length - 1]?.focus();
		} else if (event.key === 'Tab') {
			hide(false);
		}
	}

	function select(item: MenuAction) {
		if (item.disabled) return;
		if (item.href || item.form) {
			// Close on the next task, not now: removing a link or submit
			// button from the DOM inside its own click handler can cancel the
			// navigation or the form submission the click was for.
			setTimeout(() => hide(false), 0);
			item.onSelect?.();
			return;
		}
		// A plain callback: close first and hand focus back to the trigger,
		// so a dialog the callback opens returns focus there when it closes.
		hide();
		item.onSelect?.();
	}

	$effect(() => {
		if (!open) return;
		const onPointer = (event: PointerEvent) => {
			if (root && !root.contains(event.target as Node)) hide(false);
		};
		document.addEventListener('pointerdown', onPointer);
		return () => document.removeEventListener('pointerdown', onPointer);
	});

	const itemClass = (item: MenuAction) =>
		cn(
			'flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left text-sm outline-none',
			'hover:bg-muted focus-visible:bg-muted',
			item.tone === 'critical' ? 'text-destructive' : 'text-popover-foreground',
			item.disabled && 'pointer-events-none opacity-50'
		);
</script>

<div class="relative inline-flex" bind:this={root}>
	<button
		bind:this={button}
		type="button"
		class={cn(
			trigger ? '' : buttonVariants({ variant, size: iconOnly ? 'icon' : size }),
			triggerClass
		)}
		aria-haspopup="menu"
		aria-expanded={open}
		aria-controls={open ? `${uid}-menu` : undefined}
		aria-label={iconOnly ? label : undefined}
		title={iconOnly ? label : undefined}
		onclick={() => (open ? hide() : show())}
		onkeydown={onTriggerKeydown}
	>
		{#if trigger}
			<!--
				A custom trigger shows its own text (the sidebar's name and
				role), so the label joins it as hidden text rather than
				replacing it via aria-label: an aria-label that does not
				contain the visible words fails WCAG 2.5.3 (axe
				label-content-name-mismatch) and breaks voice control.
			-->
			{@render trigger()}
			<span class="sr-only">{label}</span>
		{:else if iconOnly}
			<Ellipsis class="h-4 w-4" aria-hidden="true" />
		{:else}
			{label}
		{/if}
	</button>

	{#if open}
		<div
			bind:this={menu}
			id={`${uid}-menu`}
			role="menu"
			tabindex="-1"
			aria-label={label}
			onkeydown={onMenuKeydown}
			class={cn(
				'absolute z-50 min-w-[12rem] max-w-[18rem] rounded-[var(--admin-radius-control)] border border-border bg-popover p-1 shadow-[var(--admin-shadow-overlay)]',
				align === 'end' ? 'right-0' : 'left-0',
				placement === 'bottom' ? 'top-full mt-1' : 'bottom-full mb-1',
				menuClass
			)}
		>
			{#each items as item (item.label)}
				{@const Icon = item.icon}
				{#if item.href}
					<a
						role="menuitem"
						tabindex="-1"
						href={item.href}
						target={item.external ? '_blank' : undefined}
						rel={item.external ? 'noopener noreferrer' : undefined}
						aria-disabled={item.disabled ? 'true' : undefined}
						class={itemClass(item)}
						onclick={() => select(item)}
					>
						{#if Icon}<Icon class="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />{/if}
						<span class="min-w-0 flex-1 truncate">{item.label}</span>
						{#if item.external}<ExternalLink class="h-3.5 w-3.5 shrink-0 opacity-60" aria-hidden="true" />{/if}
					</a>
				{:else}
					<button
						role="menuitem"
						tabindex="-1"
						type={item.form ? 'submit' : 'button'}
						form={item.form}
						formaction={item.formaction}
						aria-disabled={item.disabled ? 'true' : undefined}
						class={itemClass(item)}
						onclick={() => select(item)}
					>
						{#if Icon}<Icon class="h-4 w-4 shrink-0 opacity-70" aria-hidden="true" />{/if}
						<span class="min-w-0 flex-1 truncate">{item.label}</span>
					</button>
				{/if}
			{/each}
		</div>
	{/if}
</div>
