<script lang="ts">
	/**
	 * Responsive `<img>` (v1.9). Uses Cloudflare's URL-based image
	 * transformations (`/cdn-cgi/image/width=W,format=auto/<src>`) when the
	 * deployment has them: IMAGE_TRANSFORMS=true, read from the (www) layout
	 * data exactly as the shop images do. Without them those URLs 404, so
	 * the original is served instead (v5.1 SF-09), and a failed resized
	 * load still falls back to the original.
	 *
	 * Usage:
	 *   <ResponsiveImage src="/api/media/abc123" alt="Khao pad" />
	 *
	 * With transforms, the component emits `srcset` with three widths (640,
	 * 1024, 1920) and a `sizes` attribute that defaults to "100vw on phones,
	 * 768px on tablets, 960px on desktop" — override per-instance when the
	 * image lives in a narrow column.
	 */
	import { page } from '$app/state';
	import { responsiveSources } from './responsive-image';

	type Props = {
		src: string;
		alt: string;
		/** CSS sizes attribute. Default targets the article reading column. */
		sizes?: string;
		class?: string;
		/** Aspect ratio class (e.g. `aspect-[16/9]`). */
		aspect?: string;
		loading?: 'lazy' | 'eager';
		decoding?: 'async' | 'sync' | 'auto';
		/** Override the layout's IMAGE_TRANSFORMS flag. */
		transforms?: boolean;
	};

	let {
		src,
		alt,
		sizes = '(max-width: 640px) 100vw, (max-width: 1024px) 768px, 960px',
		class: className = '',
		aspect = '',
		loading = 'lazy',
		decoding = 'async',
		transforms,
	}: Props = $props();

	let failed = $state(false);
	const sources = $derived(
		responsiveSources(src, !failed && (transforms ?? page.data?.imageTransforms === true)),
	);
</script>

<img
	src={sources.src}
	srcset={sources.srcset}
	sizes={sources.srcset ? sizes : undefined}
	{alt}
	{loading}
	{decoding}
	onerror={() => {
		if (sources.srcset) failed = true;
	}}
	class={`${aspect} ${className}`.trim()}
/>
