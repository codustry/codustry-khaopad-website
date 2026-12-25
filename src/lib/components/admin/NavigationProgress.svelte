<script lang="ts">
	/**
	 * Top loading bar for client-side navigation (Shopify admin pattern).
	 *
	 * Shopify removed skeleton screens between pages because swapping the
	 * page for placeholders shifts the layout; it shows a thin bar at the
	 * top instead while the next page's data loads. Without any indicator
	 * a slow navigation (a Worker cold start) leaves the old page on
	 * screen and the click reads as ignored.
	 *
	 * Appears only after 150 ms, so fast navigations stay quiet. Uses
	 * `transform: scaleX` (no layout work). Reduced motion: no trickle
	 * animation, the bar simply appears and disappears.
	 */
	import { navigating } from '$app/state';
	import { onDestroy } from 'svelte';
	import * as m from '$lib/paraglide/messages';
	import { createDelayedFlag, trickle } from './delayed-flag';

	const SHOW_AFTER_MS = 150;

	let visible = $state(false);
	let progress = $state(0);
	let finishing = $state(false);
	let interval: ReturnType<typeof setInterval> | null = null;
	let hideTimer: ReturnType<typeof setTimeout> | null = null;

	function stopTimers() {
		if (interval) clearInterval(interval);
		if (hideTimer) clearTimeout(hideTimer);
		interval = null;
		hideTimer = null;
	}

	const flag = createDelayedFlag(SHOW_AFTER_MS, (on) => {
		if (on) {
			stopTimers();
			finishing = false;
			progress = 0.08;
			visible = true;
			interval = setInterval(() => (progress = trickle(progress)), 200);
		} else if (visible) {
			stopTimers();
			finishing = true;
			progress = 1;
			hideTimer = setTimeout(() => {
				visible = false;
				finishing = false;
				progress = 0;
			}, 250);
		}
	});

	$effect(() => {
		flag.set(navigating.to !== null);
	});

	onDestroy(() => {
		flag.dispose();
		stopTimers();
	});
</script>

{#if visible}
	<div
		role="progressbar"
		aria-label={m.admin_loading_page()}
		aria-valuemin={0}
		aria-valuemax={100}
		aria-valuenow={Math.round(progress * 100)}
		data-admin-progress
		class="pointer-events-none fixed inset-x-0 top-0 z-[90] h-0.5"
	>
		<div
			class="h-full origin-left bg-primary transition-[transform,opacity] duration-200 ease-out motion-reduce:transition-none"
			style:transform="scaleX({progress})"
			style:opacity={finishing ? 0 : 1}
		></div>
	</div>
{/if}
