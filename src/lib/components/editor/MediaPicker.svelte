<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { focusTrap } from '$lib/components/admin/focus-trap';
	import type { MediaRecord } from '$lib/server/media/types';

	let {
		open = $bindable(false),
		onSelect,
		multiple = false,
		onSelectMany,
		exclude = []
	}: {
		open?: boolean;
		onSelect?: (media: MediaRecord) => void;
		/**
		 * Pick several items, then confirm with "Add N". Calls
		 * `onSelectMany` with them in the order they were picked.
		 */
		multiple?: boolean;
		onSelectMany?: (media: MediaRecord[]) => void;
		/** Ids already chosen elsewhere (shown as added, not pickable). */
		exclude?: string[];
	} = $props();

	let picked = $state<MediaRecord[]>([]);
	const excluded = $derived(new Set(exclude));

	let items = $state<MediaRecord[]>([]);
	let loading = $state(false);
	let error = $state<string | null>(null);
	let loaded = $state(false);

	async function load() {
		loading = true;
		error = null;
		try {
			const res = await fetch('/api/media', { headers: { accept: 'application/json' } });
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			const data = (await res.json()) as { items: MediaRecord[] };
			items = data.items;
			loaded = true;
		} catch (err) {
			error = err instanceof Error ? err.message : 'Failed to load media';
		} finally {
			loading = false;
		}
	}

	// Lazy-load on first open so the initial article-edit render isn't blocked.
	$effect(() => {
		if (open && !loaded && !loading) {
			load();
		}
	});

	function close() {
		open = false;
		picked = [];
	}

	function pick(media: MediaRecord) {
		if (multiple) {
			picked = picked.some((p) => p.id === media.id)
				? picked.filter((p) => p.id !== media.id)
				: [...picked, media];
			return;
		}
		onSelect?.(media);
		close();
	}

	function confirmMany() {
		onSelectMany?.(picked);
		close();
	}

</script>

{#if open}
	<div
		class="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
		onclick={close}
		role="presentation"
	>
		<div
			class="bg-card border border-border rounded-lg shadow-xl max-w-3xl w-full max-h-[80vh] flex flex-col"
			onclick={(e) => e.stopPropagation()}
			role="dialog"
			aria-modal="true"
			aria-label={m.cms_editor_media_picker_title()}
			use:focusTrap={{ onEscape: close }}
		>
			<header class="flex items-center justify-between p-4 border-b border-border">
				<h2 class="font-semibold">{m.cms_editor_media_picker_title()}</h2>
				<button
					type="button"
					onclick={close}
					class="grid h-11 w-11 place-items-center rounded-md text-muted-foreground hover:text-foreground text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
					aria-label={m.cms_cancel()}
					data-autofocus
				>
					✕
				</button>
			</header>

			<div class="flex-1 overflow-y-auto p-4">
				{#if loading}
					<p class="text-sm text-muted-foreground">{m.cms_editor_media_picker_loading()}</p>
				{:else if error}
					<p class="text-sm text-destructive">{error}</p>
				{:else if items.length === 0}
					<p class="text-sm text-muted-foreground">{m.cms_media_empty()}</p>
				{:else}
					<div class="grid grid-cols-3 sm:grid-cols-4 md:grid-cols-5 gap-2">
						{#each items as media (media.id)}
							{@const order = picked.findIndex((p) => p.id === media.id)}
							{@const already = multiple && excluded.has(media.id)}
							<button
								type="button"
								onclick={() => pick(media)}
								disabled={already}
								aria-pressed={multiple && !already ? order >= 0 : undefined}
								aria-label={already ? m.cms_media_picker_already_added({ name: media.filename }) : undefined}
								class="group relative border rounded-md overflow-hidden aspect-square hover:border-primary focus:outline-none focus:ring-2 focus:ring-primary disabled:cursor-not-allowed disabled:opacity-50 {order >= 0
									? 'border-primary ring-2 ring-primary'
									: 'border-border'}"
								title={media.filename}
							>
								{#if order >= 0}
									<span
										class="absolute left-1 top-1 z-10 grid h-6 min-w-6 place-items-center rounded-full bg-primary px-1 text-xs font-semibold text-primary-foreground"
										aria-hidden="true">{order + 1}</span
									>
								{/if}
								{#if media.mimeType.startsWith('image/')}
									<img
										src={`/api/media/${media.id}`}
										alt={media.altText ?? media.filename}
										class="w-full h-full object-cover"
										loading="lazy"
									/>
								{:else}
									<div
										class="w-full h-full flex flex-col items-center justify-center bg-muted text-muted-foreground p-2 text-center"
									>
										<span class="text-xs font-mono truncate w-full">{media.filename}</span>
										<span class="text-xs mt-1">{media.mimeType}</span>
									</div>
								{/if}
								<!-- Always shown on touch screens, which have no hover. -->
								<span
									class="type-caption absolute inset-x-0 bottom-0 truncate bg-black/60 px-1 py-0.5 text-white md:opacity-0 md:group-hover:opacity-100 md:group-focus-visible:opacity-100"
								>
									{media.altText || media.filename}
								</span>
							</button>
						{/each}
					</div>
				{/if}
			</div>
			{#if multiple}
				<footer class="flex items-center justify-between gap-3 border-t border-border p-4">
					<p class="text-sm text-muted-foreground" aria-live="polite">
						{m.cms_media_picker_selected({ count: String(picked.length) })}
					</p>
					<div class="flex gap-2">
						<button
							type="button"
							onclick={close}
							class="inline-flex h-11 items-center rounded-md border border-input px-4 text-sm font-medium hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
						>
							{m.cms_cancel()}
						</button>
						<button
							type="button"
							onclick={confirmMany}
							disabled={picked.length === 0}
							class="inline-flex h-11 items-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:h-9"
						>
							{m.cms_media_picker_add_selected({ count: String(picked.length) })}
						</button>
					</div>
				</footer>
			{/if}
		</div>
	</div>
{/if}
