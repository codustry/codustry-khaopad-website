<script lang="ts" module>
	/**
	 * Status pill for content and commerce states.
	 *
	 * ## Labels and tones come from one map
	 *
	 * Pass `domain` and the stored `status`, and the label (translated) and
	 * tone come from `status-map.ts`. The raw value is never printed for a
	 * known status: before the map, pages showed `active`, `pending` and
	 * `paid` straight from the database, next to Title Case labels on the
	 * same screen.
	 *
	 * Without `domain`, `label` and `tone` are used as given (or derived
	 * from `toneForStatus`), so existing call sites keep working while the
	 * per-screen PRs move them onto domains.
	 *
	 * ## Colour
	 *
	 * Tones are admin tokens (`--admin-*` in app.css), declared for light
	 * and dark. Deliberately not red/green alone: roughly 1 in 12 men has a
	 * red-green colour deficiency, so the label text carries the meaning
	 * and colour only reinforces it.
	 */
	import {
		TONE_CLASSES,
		statusEntry,
		statusLabel,
		type BadgeProgress,
		type BadgeTone,
		type StatusDomain
	} from './status-map';

	/**
	 * `danger` is the pre-map name for `critical` and is still accepted, so
	 * call sites that pass it keep rendering red.
	 */
	export type StatusTone = BadgeTone | 'danger';

	/**
	 * Tone for a bare status string, for callers that do not pass a domain.
	 * Follows the map's rules: draft and refunded are neutral, "needs
	 * action" states are attention.
	 *
	 * Unknown values fall through to `neutral` rather than throwing: a
	 * plugin can introduce a status this map has never seen, and a badge
	 * is not worth crashing a page over.
	 */
	const STATUS_TONES: Record<string, BadgeTone> = {
		published: 'success',
		active: 'success',
		completed: 'success',
		succeeded: 'success',
		delivered: 'success',
		approved: 'success',

		paid: 'neutral',
		fulfilled: 'neutral',
		draft: 'neutral',
		archived: 'neutral',
		refunded: 'neutral',
		partially_refunded: 'neutral',
		cancelled: 'neutral',
		canceled: 'neutral',

		scheduled: 'info',
		processing: 'info',

		pending: 'attention',
		unfulfilled: 'attention',

		expired: 'warning',

		failed: 'critical',
		spam: 'critical',
		rejected: 'critical'
	};

	export function toneForStatus(status: string): BadgeTone {
		return STATUS_TONES[status.toLowerCase()] ?? 'neutral';
	}

	function normaliseTone(tone: StatusTone): BadgeTone {
		return tone === 'danger' ? 'critical' : tone;
	}
</script>

<script lang="ts">
	import { cn } from '$lib/utils';

	let {
		status,
		domain,
		label,
		tone,
		progress,
		class: className = ''
	}: {
		/** The raw stored status. */
		status: string;
		/** Resolve label and tone through the status map. */
		domain?: StatusDomain;
		/** Display text, already translated. Wins over the map. */
		label?: string;
		tone?: StatusTone;
		/** Leading progress dot (Polaris): incomplete, partial, complete. */
		progress?: BadgeProgress;
		class?: string;
	} = $props();

	const entry = $derived(domain ? statusEntry(domain, status) : undefined);
	const resolvedTone = $derived<BadgeTone>(
		tone ? normaliseTone(tone) : (entry?.tone ?? toneForStatus(status))
	);
	const resolvedLabel = $derived(label ?? (domain ? statusLabel(domain, status) : status));
	const resolvedProgress = $derived(progress ?? entry?.progress);
</script>

<!--
	`rounded-full`, 12px medium text: the Polaris badge. No border, so the
	pill keeps its box size next to unbadged siblings in a table cell.
-->
<span
	class={cn(
		'inline-flex max-w-full items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium leading-4',
		TONE_CLASSES[resolvedTone],
		className
	)}
>
	{#if resolvedProgress}
		<svg viewBox="0 0 10 10" class="h-2.5 w-2.5 shrink-0" aria-hidden="true">
			<circle cx="5" cy="5" r="4" fill="none" stroke="currentColor" stroke-width="1.5" />
			{#if resolvedProgress === 'complete'}
				<circle cx="5" cy="5" r="4" fill="currentColor" />
			{:else if resolvedProgress === 'partial'}
				<path d="M5 1 A4 4 0 0 1 5 9 Z" fill="currentColor" />
			{/if}
		</svg>
	{/if}
	<span class="truncate">{resolvedLabel}</span>
</span>
