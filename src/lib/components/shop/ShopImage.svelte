<script lang="ts">
	/**
	 * Product image with responsive sources (srcset when the deployment has
	 * Cloudflare Image Transformations; see $lib/shop/image), intrinsic
	 * size for layout stability, and a priority mode for the product-page
	 * hero (the LCP element): eager + fetchpriority="high".
	 */
	import { page } from '$app/state';
	import { shopImageSources } from '$lib/shop/image';

	type Props = {
		mediaId: string;
		alt: string;
		/** CSS sizes: how wide the image renders at each breakpoint. */
		sizes: string;
		width?: number;
		height?: number;
		priority?: boolean;
		class?: string;
	};

	let {
		mediaId,
		alt,
		sizes,
		width,
		height,
		priority = false,
		class: className = ''
	}: Props = $props();

	const sources = $derived(
		shopImageSources(mediaId, { transforms: page.data?.imageTransforms === true })
	);
</script>

<img
	src={sources.src}
	srcset={sources.srcset}
	sizes={sources.srcset ? sizes : undefined}
	{alt}
	{width}
	{height}
	loading={priority ? 'eager' : 'lazy'}
	fetchpriority={priority ? 'high' : 'auto'}
	decoding={priority ? 'sync' : 'async'}
	class={className}
/>
