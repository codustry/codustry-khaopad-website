<script lang="ts" module>
	import { tv, type VariantProps } from 'tailwind-variants';

	export const buttonVariants = tv({
		base: "inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 [&_svg]:size-4 [&_svg]:shrink-0",
		variants: {
			variant: {
				default: 'bg-primary text-primary-foreground hover:bg-primary/90',
				destructive:
					'bg-destructive text-destructive-foreground hover:bg-destructive/90',
				outline:
					'border border-input bg-background hover:bg-accent hover:text-accent-foreground',
				secondary:
					'bg-secondary text-secondary-foreground hover:bg-secondary/80',
				ghost: 'hover:bg-accent hover:text-accent-foreground',
				link: 'text-primary underline-offset-4 hover:underline',
			},
			// Mobile-first sizing: at least 44×44 on phones (below md, 768px),
			// denser on desktop. 44px is the Apple/Google minimum tap target;
			// `sm` used to stay 36px on phones and narrow labels ("ลบ") left
			// buttons 26px wide. min-w-11 keeps a one-word button tappable.
			// scripts/admin-touch-audit.mjs measures this in CI.
			size: {
				default: 'h-11 min-w-11 px-4 py-2 md:h-9 md:min-w-0',
				sm: 'h-11 min-w-11 rounded-md px-3 text-sm md:h-8 md:min-w-0 md:text-xs',
				lg: 'h-12 min-w-11 rounded-md px-6 md:h-10 md:min-w-0',
				icon: 'h-11 w-11 md:h-9 md:w-9',
			},
		},
		defaultVariants: { variant: 'default', size: 'default' },
	});

	export type ButtonVariant = VariantProps<typeof buttonVariants>['variant'];
	export type ButtonSize = VariantProps<typeof buttonVariants>['size'];
</script>

<script lang="ts">
	import { cn } from '$lib/utils';
	import type { HTMLButtonAttributes, HTMLAnchorAttributes } from 'svelte/elements';
	import type { Snippet } from 'svelte';

	type Props =
		| ({
				href: string;
				variant?: ButtonVariant;
				size?: ButtonSize;
				class?: string;
				children?: Snippet;
		  } & Omit<HTMLAnchorAttributes, 'class' | 'children'>)
		| ({
				href?: undefined;
				variant?: ButtonVariant;
				size?: ButtonSize;
				class?: string;
				children?: Snippet;
		  } & Omit<HTMLButtonAttributes, 'class' | 'children'>);

	let { class: className = '', variant, size, href, children, ...rest }: Props = $props();
</script>

{#if href}
	<a
		{href}
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		{...rest as HTMLAnchorAttributes}
	>
		{@render children?.()}
	</a>
{:else}
	<button
		data-slot="button"
		class={cn(buttonVariants({ variant, size }), className)}
		{...rest as HTMLButtonAttributes}
	>
		{@render children?.()}
	</button>
{/if}
