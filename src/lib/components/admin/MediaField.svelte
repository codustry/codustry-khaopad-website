<script lang="ts">
	/**
	 * Pick a media item instead of pasting its id (X13).
	 *
	 * Thumbnail, "Choose" (opens the library picker), "Remove". The form
	 * still posts the bare media id under `name`, so server actions are
	 * unchanged. The id field stays available in a collapsed disclosure for
	 * people who copy ids around, but it is no longer the main control.
	 */
	import * as m from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui';
	import MediaPicker from '$lib/components/editor/MediaPicker.svelte';
	import { ImageIcon } from '@lucide/svelte';
	import type { MediaRecord } from '$lib/server/media/types';

	let {
		name,
		value = $bindable(''),
		label,
		help
	}: {
		/** Form field name; posts the media id. */
		name: string;
		value?: string;
		/** Accessible name for the control group. */
		label: string;
		help?: string;
	} = $props();

	let pickerOpen = $state(false);
	let filename = $state<string | null>(null);
	let broken = $state(false);
	const uid = $props.id();

	function onSelect(media: MediaRecord) {
		value = media.id;
		filename = media.filename;
		broken = false;
	}

	function remove() {
		value = '';
		filename = null;
		broken = false;
	}
</script>

<div role="group" aria-labelledby={`${uid}-label`} class="space-y-3">
	<span id={`${uid}-label`} class="sr-only">{label}</span>
	<div class="flex items-start gap-3">
		{#if value && !broken}
			<img
				src={`/api/media/${value}`}
				alt=""
				class="h-20 w-20 shrink-0 rounded-md border border-border object-cover"
				onerror={() => (broken = true)}
			/>
		{:else}
			<div
				class="grid h-20 w-20 shrink-0 place-items-center rounded-md border border-dashed border-border text-muted-foreground"
			>
				<ImageIcon class="h-6 w-6" aria-hidden="true" />
			</div>
		{/if}
		<div class="min-w-0 flex-1 space-y-2">
			<p class="truncate text-sm">
				{#if value}
					{filename ?? (broken ? m.admin_media_field_unavailable() : m.admin_media_field_selected())}
				{:else}
					<span class="text-muted-foreground">{m.cms_cover_media_none()}</span>
				{/if}
			</p>
			<div class="flex flex-wrap gap-2">
				<Button type="button" variant="outline" size="sm" onclick={() => (pickerOpen = true)}>
					{value ? m.admin_media_field_replace() : m.admin_media_field_choose()}
				</Button>
				{#if value}
					<Button type="button" variant="ghost" size="sm" class="text-destructive" onclick={remove}>
						{m.cms_cover_media_clear()}
					</Button>
				{/if}
			</div>
		</div>
	</div>
	{#if help}
		<p class="text-[13px] leading-[18px] text-muted-foreground">{help}</p>
	{/if}
	<details class="text-[13px]">
		<summary class="flex min-h-11 cursor-pointer items-center text-muted-foreground hover:text-foreground md:min-h-0">
			{m.admin_media_field_id()}
		</summary>
		<input
			{name}
			bind:value
			oninput={() => {
				filename = null;
				broken = false;
			}}
			placeholder={m.admin_reg_media_id()}
			aria-label={`${label}: ${m.admin_media_field_id()}`}
			class="mt-2 w-full rounded-md border border-input bg-card px-3 py-2 font-mono text-base shadow-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:text-sm"
		/>
	</details>
</div>

<MediaPicker bind:open={pickerOpen} {onSelect} />
