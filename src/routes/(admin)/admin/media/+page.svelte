<script lang="ts">
	import { resolve } from '$app/paths';
	import { invalidateAll } from '$app/navigation';
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { CheckCircle2, CircleAlert, LoaderCircle, Upload } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import {
		Page,
		Card,
		EmptyState,
		FormField,
		TextInput,
		Select,
		confirmAction,
		toast
	} from '$lib/components/admin';
	import Modal from '$lib/components/admin/Modal.svelte';
	import type { MediaFolderRecord, MediaRecord } from '$lib/server/media/types';
	import {
		checkUpload,
		formatMegabytes,
		problemFromResponse,
		type UploadProblem
	} from '$lib/media/upload-check';

	let {
		data,
	}: {
		data: {
			items: MediaRecord[];
			folders: MediaFolderRecord[];
			activeFolderId: string | null;
			isFiltered: boolean;
			user?: { role: string };
		};
	} = $props();

	let uploading = $state(false);
	let uploadError = $state<string | null>(null);
	/** Polite status line for actions that otherwise give no feedback. */
	let notice = $state<string | null>(null);
	let noticeTimer: ReturnType<typeof setTimeout> | undefined;
	function announce(text: string) {
		notice = text;
		clearTimeout(noticeTimer);
		noticeTimer = setTimeout(() => (notice = null), 4000);
	}

	function describeProblem(
		p: UploadProblem | { kind: 'server'; status: number; message: string | null }
	): string {
		if (p.kind === 'too_large') return m.cms_media_error_too_large({ max: formatMegabytes(p.maxBytes) });
		if (p.kind === 'type') return m.cms_media_error_type();
		return m.cms_media_error_server({ status: String(p.status) });
	}

	async function copyId(id: string) {
		try {
			await navigator.clipboard.writeText(id);
			announce(m.cms_media_copied());
		} catch {
			announce(m.cms_media_copy_failed());
		}
	}
	let fileInput = $state<HTMLInputElement | null>(null);
	let altText = $state('');

	let creatingFolder = $state(false);
	let newFolderName = $state('');

	let renamingId = $state<string | null>(null);
	let renameValue = $state('');

	const activeFolderId = $derived(data.activeFolderId);
	const isFiltered = $derived(data.isFiltered);
	const canManage = $derived(
		Boolean(data.user && ['super_admin', 'admin', 'editor'].includes(data.user.role)),
	);

	// Build a parent → children map for the folder tree. Local to the
	// derived; never read reactively (rebuilt every invocation), so a
	// plain Map is correct — no need for SvelteMap's reactivity overhead.
	const childrenByParent = $derived.by(() => {
		// eslint-disable-next-line svelte/prefer-svelte-reactivity -- local lookup, not reactive state
		const map = new Map<string | null, MediaFolderRecord[]>();
		for (const f of data.folders) {
			const parent = f.parentId ?? null;
			if (!map.has(parent)) map.set(parent, []);
			map.get(parent)!.push(f);
		}
		for (const arr of map.values()) {
			arr.sort((a, b) => a.name.localeCompare(b.name));
		}
		return map;
	});
	const folderById = $derived(new Map(data.folders.map((f) => [f.id, f])));

	/** Folders in tree order, indented by depth, for the move picker. */
	const folderOptions = $derived.by(() => {
		const out: { id: string; label: string }[] = [];
		const walk = (parent: string | null, depth: number) => {
			for (const f of childrenByParent.get(parent) ?? []) {
				out.push({ id: f.id, label: `${'\u2014 '.repeat(depth)}${f.name}` });
				walk(f.id, depth + 1);
			}
		};
		walk(null, 0);
		return out;
	});

	// Details sheet: alt text, folder (the touch alternative to drag and
	// drop), copy ID and delete for one file.
	let detailsOpen = $state(false);
	let detailsItem = $state<MediaRecord | null>(null);
	let detailsDeleteForm = $state<HTMLFormElement | null>(null);
	function openDetails(item: MediaRecord) {
		detailsItem = item;
		detailsOpen = true;
	}
	async function deleteFromDetails() {
		if (!detailsItem) return;
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: detailsItem.filename }),
			body: m.cms_media_delete_confirm(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) detailsDeleteForm?.requestSubmit();
	}

	/** Per-file progress for the current batch. */
	type UploadRow = { id: number; name: string; state: 'queued' | 'uploading' | 'done' | 'error'; message?: string };
	let uploads = $state<UploadRow[]>([]);
	let dragActive = $state(false);
	let nextUploadId = 0;

	/**
	 * Uploads files one after another (the media endpoint takes one file
	 * per request), each with its own status row, then refreshes the grid
	 * once. Client-side checks (size, type) fail a row without a request.
	 */
	async function uploadFiles(files: File[]) {
		if (files.length === 0 || uploading) return;
		uploadError = null;
		uploading = true;
		const alt = files.length === 1 ? altText.trim() : '';
		uploads = files.map((f) => ({ id: nextUploadId++, name: f.name, state: 'queued' }));
		let anyDone = false;
		for (let i = 0; i < files.length; i++) {
			const file = files[i];
			const problem = checkUpload(file);
			if (problem) {
				uploads[i] = { ...uploads[i], state: 'error', message: describeProblem(problem) };
				continue;
			}
			uploads[i] = { ...uploads[i], state: 'uploading' };
			try {
				const body = new FormData();
				body.append('file', file);
				if (alt) body.append('altText', alt);
				if (activeFolderId) body.append('folderId', activeFolderId);
				const res = await fetch('/api/media', { method: 'POST', body });
				if (!res.ok) {
					const message = describeProblem(problemFromResponse(res.status, await res.text()));
					uploads[i] = { ...uploads[i], state: 'error', message };
					continue;
				}
				uploads[i] = { ...uploads[i], state: 'done' };
				anyDone = true;
			} catch {
				uploads[i] = { ...uploads[i], state: 'error', message: m.cms_media_error_network() };
			}
		}
		uploading = false;
		if (fileInput) fileInput.value = '';
		if (anyDone) {
			altText = '';
			await invalidateAll();
			announce(m.cms_media_uploaded());
		}
	}

	function onFilesChosen() {
		void uploadFiles(Array.from(fileInput?.files ?? []));
	}

	/** Only file drags light up the zone; a tile being moved to a folder is not an upload. */
	const isFileDrag = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));

	function onZoneDragOver(e: DragEvent) {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		dragActive = true;
	}

	function onZoneDrop(e: DragEvent) {
		if (!isFileDrag(e)) return;
		e.preventDefault();
		dragActive = false;
		void uploadFiles(Array.from(e.dataTransfer?.files ?? []));
	}

	/**
	 * Confirm before a delete form submits. The first submit is stopped
	 * before `use:enhance` sees it (attribute listeners run first); after
	 * the dialog, the form is resubmitted once with a flag that lets it
	 * through to enhance.
	 */
	async function confirmDelete(e: SubmitEvent, message: string) {
		const form = e.currentTarget as HTMLFormElement;
		if (form.dataset.confirmed === '1') {
			delete form.dataset.confirmed;
			return;
		}
		e.preventDefault();
		e.stopImmediatePropagation();
		const ok = await confirmAction({
			title: message,
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) {
			form.dataset.confirmed = '1';
			form.requestSubmit();
		}
	}

	function isImage(mime: string): boolean {
		return mime.startsWith('image/');
	}
	function fmtBytes(n: number): string {
		if (n < 1024) return `${n} B`;
		if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
		return `${(n / 1024 / 1024).toFixed(1)} MB`;
	}

	function startRename(folder: MediaFolderRecord) {
		renamingId = folder.id;
		renameValue = folder.name;
	}

	async function moveMedia(mediaId: string, folderId: string | null) {
		const body = new FormData();
		body.append('id', mediaId);
		body.append('folder_id', folderId ?? '');
		const res = await fetch(`${page.url.pathname}?/moveMedia`, {
			method: 'POST',
			body,
		});
		if (res.ok) await invalidateAll();
	}

	// Drag-drop wiring: each tile is draggable; each folder row is a drop target.
	function onDragStart(e: DragEvent, mediaId: string) {
		if (!canManage || !e.dataTransfer) return;
		e.dataTransfer.setData('application/x-media-id', mediaId);
		e.dataTransfer.effectAllowed = 'move';
	}
	function onDragOver(e: DragEvent) {
		if (!canManage) return;
		e.preventDefault();
		if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
	}
	function onDrop(e: DragEvent, folderId: string | null) {
		if (!canManage) return;
		e.preventDefault();
		const id = e.dataTransfer?.getData('application/x-media-id');
		if (id) void moveMedia(id, folderId);
	}

	// Tree keyboard support: ArrowUp/ArrowDown move focus between visible
	// treeitems; Space activates the focused item (Enter is native on links).
	function onTreeKeydown(e: KeyboardEvent) {
		const tree = e.currentTarget as HTMLElement;
		const target = (e.target as HTMLElement | null)?.closest<HTMLElement>('[role="treeitem"]');
		if (!target) return;
		if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
			e.preventDefault();
			const items = Array.from(tree.querySelectorAll<HTMLElement>('[role="treeitem"]'));
			const next = items[items.indexOf(target) + (e.key === 'ArrowDown' ? 1 : -1)];
			next?.focus();
		} else if (e.key === ' ') {
			e.preventDefault();
			target.click();
		}
	}
</script>

<svelte:head>
	<title>{m.cms_media()} — {adminBrand()}</title>
</svelte:head>

<Page
	width="wide"
	title={m.cms_media()}
	description={m.cms_media_help()}
	primaryAction={{ label: m.admin_media_upload_files(), onSelect: () => fileInput?.click() }}
>
	<div class="space-y-[var(--admin-space-section)]">
	<Card>
		<div
			role="group"
			aria-label={m.admin_media_upload_files()}
			ondragover={onZoneDragOver}
			ondragleave={() => (dragActive = false)}
			ondrop={onZoneDrop}
			class="rounded-[var(--admin-radius-control)] border-2 border-dashed px-4 py-4 text-center md:py-6 transition-colors {dragActive
				? 'border-primary bg-muted'
				: 'border-border'}"
		>
			<Upload class="mx-auto h-6 w-6 text-muted-foreground" aria-hidden="true" />
			<p class="type-body mt-2 text-muted-foreground">{m.admin_media_drop_hint()}</p>
			<input
				bind:this={fileInput}
				type="file"
				multiple
				accept="image/jpeg,image/png,image/webp,image/avif,image/gif,video/mp4,video/webm,video/quicktime,audio/*,application/pdf"
				onchange={onFilesChosen}
				class="sr-only"
				id="media-file-input"
				aria-label={m.cms_media_file()}
			/>
			<Button type="button" variant="outline" class="mt-3" disabled={uploading} onclick={() => fileInput?.click()}>
				{uploading ? m.cms_media_uploading() : m.admin_media_choose_files()}
			</Button>
		</div>
		<FormField label={m.admin_media_alt_single()}>
			{#snippet control(a)}
				<TextInput id={a.id} aria-describedby={a.describedBy} bind:value={altText} width="medium" />
			{/snippet}
		</FormField>
		{#if activeFolderId}
			{@const f = folderById.get(activeFolderId)}
			{#if f}
				<p class="type-help text-muted-foreground">
					{m.cms_media_upload_target({ folder: f.name })}
				</p>
			{/if}
		{/if}
		{#if uploads.length > 0}
			<ul class="type-body space-y-1.5" aria-live="polite">
				{#each uploads as row (row.id)}
					<li class="flex items-start gap-2">
						{#if row.state === 'done'}
							<CheckCircle2 class="mt-0.5 h-4 w-4 shrink-0 text-[color:var(--admin-success-text)]" aria-hidden="true" />
						{:else if row.state === 'error'}
							<CircleAlert class="mt-0.5 h-4 w-4 shrink-0 text-destructive" aria-hidden="true" />
						{:else}
							<LoaderCircle class="mt-0.5 h-4 w-4 shrink-0 animate-spin text-muted-foreground" aria-hidden="true" />
						{/if}
						<span class="min-w-0 flex-1 truncate">{row.name}</span>
						<span class="type-help shrink-0 {row.state === 'error' ? 'text-destructive' : 'text-muted-foreground'}">
							{row.state === 'done'
								? m.admin_media_upload_done()
								: row.state === 'error'
									? row.message
									: row.state === 'uploading'
										? m.cms_media_uploading()
										: ''}
						</span>
					</li>
				{/each}
			</ul>
		{/if}
		{#if uploadError}
			<p role="alert" class="type-body text-destructive">{uploadError}</p>
		{/if}
		<p role="status" aria-live="polite" class="type-body text-muted-foreground empty:hidden">{notice ?? ''}</p>
	</Card>

	<div class="grid gap-[var(--admin-space-section)] lg:grid-cols-[14rem_1fr]">
		<!-- Folder tree sidebar -->
		<Card class="h-fit p-3 [&>*+*]:mt-2"><aside class="space-y-2">
			<div class="flex items-center justify-between">
				<h2 class="type-subheading">{m.cms_media_folders()}</h2>
				{#if canManage}
					<Button
						type="button"
						variant="outline"
						size="sm"
						onclick={() => (creatingFolder = !creatingFolder)}
					>
						{creatingFolder ? m.cms_cancel() : m.cms_media_folder_new()}
					</Button>
				{/if}
			</div>

			{#if creatingFolder}
				<form
					method="POST"
					action="?/createFolder"
					use:enhance={() =>
						async ({ update, result }) => {
							await update();
							if (result.type === 'success') {
								creatingFolder = false;
								newFolderName = '';
							}
						}}
					class="space-y-1.5 border border-border rounded-md p-2 bg-muted/30"
				>
					<TextInput
						name="name"
						bind:value={newFolderName}
						placeholder={m.cms_media_folder_name_placeholder()}
						aria-label={m.cms_media_folder_name_placeholder()}
						required
					/>
					{#if activeFolderId}
						<input type="hidden" name="parent_id" value={activeFolderId} />
						<p class="type-help text-muted-foreground">
							{m.cms_media_folder_will_nest({
								parent: folderById.get(activeFolderId)?.name ?? '',
							})}
						</p>
					{/if}
					<Button type="submit" size="sm" class="w-full">
						{m.cms_media_folder_create()}
					</Button>
				</form>
			{/if}

			<!-- role="tree" is a composite widget; onkeydown implements its keyboard navigation -->
			<ul class="space-y-0.5" role="tree" aria-label={m.cms_media_folders()} onkeydown={onTreeKeydown}>
				<li role="none">
					<a
						href={resolve('/(admin)/admin/media')}
						ondragover={onDragOver}
						ondrop={(e) => onDrop(e, null)}
						role="treeitem"
						aria-selected={!isFiltered}
						tabindex={!isFiltered ? 0 : -1}
						class="flex min-h-11 items-center gap-2 type-body px-2 py-1.5 rounded-md hover:bg-muted md:min-h-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {!isFiltered ? 'bg-muted type-medium' : ''}"
					>
						<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
							><circle cx="12" cy="12" r="9" /></svg
						>
						{m.cms_media_folder_all()}
					</a>
				</li>
				<li role="none">
					<a
						href={resolve('/(admin)/admin/media?folder=root')}
						ondragover={onDragOver}
						ondrop={(e) => onDrop(e, null)}
						role="treeitem"
						aria-selected={isFiltered && activeFolderId === null}
						tabindex={isFiltered && activeFolderId === null ? 0 : -1}
						class="flex min-h-11 items-center gap-2 type-body px-2 py-1.5 rounded-md hover:bg-muted md:min-h-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring {isFiltered && activeFolderId === null ? 'bg-muted type-medium' : ''}"
					>
						<svg class="size-4" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
							><path d="M3 7l4-4h4l2 2h8a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H3a2 2 0 0 1-2-2V9a2 2 0 0 1 2-2z" /></svg
						>
						{m.cms_media_folder_root()}
					</a>
				</li>
				{#snippet folderRow(folder: MediaFolderRecord, depth: number)}
					<li role="none">
						<div
							class="group flex min-h-11 items-center gap-1 type-body px-2 py-1 rounded-md hover:bg-muted md:min-h-8 {activeFolderId === folder.id ? 'bg-muted type-medium' : ''}"
							style="padding-left: {depth * 12 + 8}px;"
							role="none"
							ondragover={onDragOver}
							ondrop={(e) => onDrop(e, folder.id)}
						>
							{#if renamingId === folder.id}
								<form
									method="POST"
									action="?/renameFolder"
									use:enhance={() =>
										async ({ update, result }) => {
											await update();
											if (result.type === 'success') renamingId = null;
										}}
									class="flex-1 flex items-center gap-1"
								>
									<input type="hidden" name="id" value={folder.id} />
									<input
										name="name"
										bind:value={renameValue}
										required
										class="type-caption flex-1 px-1.5 py-0.5 border border-input rounded bg-background"
									/>
									<Button type="submit" variant="link" size="sm" class="px-1">{m.cms_save()}</Button>
								</form>
							{:else}
								<a
									href={resolve(`/(admin)/admin/media?folder=${folder.id}`)}
									role="treeitem"
									aria-selected={activeFolderId === folder.id}
									aria-expanded={childrenByParent.has(folder.id) ? true : undefined}
									tabindex={activeFolderId === folder.id ? 0 : -1}
									class="flex-1 flex items-center gap-2 self-stretch truncate rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
								>
									<svg class="size-4 shrink-0" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
										><path d="M3 7a2 2 0 0 1 2-2h3l2 2h9a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7z" /></svg
									>
									<span class="truncate">{folder.name}</span>
								</a>
								{#if canManage}
									<Button
										type="button"
										variant="ghost"
										size="sm"
										onclick={() => startRename(folder)}
										title={m.cms_media_folder_rename()}
										aria-label={m.cms_media_folder_rename()}
										class="h-11 w-11 px-0 text-muted-foreground hover:text-foreground md:h-7 md:w-7 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100"
									>
										<svg class="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
											><path d="M15 5l4 4L8 20H4v-4z" /></svg
										>
									</Button>
									<form
										method="POST"
										action="?/deleteFolder"
										onsubmit={(e) => confirmDelete(e, m.cms_media_folder_delete_confirm())}
										use:enhance
									>
										<input type="hidden" name="id" value={folder.id} />
										<Button
											type="submit"
											variant="ghost"
											size="sm"
											title={m.cms_delete()}
											aria-label={m.cms_delete()}
											class="h-11 w-11 px-0 text-muted-foreground hover:text-destructive md:h-7 md:w-7 md:opacity-0 md:group-hover:opacity-100 md:group-focus-within:opacity-100 focus-visible:opacity-100"
										>
											<svg class="size-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"
												><path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" /></svg
											>
										</Button>
									</form>
								{/if}
							{/if}
						</div>
						{#if childrenByParent.has(folder.id)}
							{#each childrenByParent.get(folder.id) ?? [] as child (child.id)}
								{@render folderRow(child, depth + 1)}
							{/each}
						{/if}
					</li>
				{/snippet}
				{#each childrenByParent.get(null) ?? [] as folder (folder.id)}
					{@render folderRow(folder, 0)}
				{/each}
			</ul>
		</aside></Card>

		<!-- Media grid -->
		<div>
			{#if data.items.length === 0}
				<Card>
					<EmptyState class="border-0" title={m.admin_media_empty_title()} description={m.cms_media_empty()}>
						{#snippet action()}
							<Button type="button" onclick={() => fileInput?.click()}>{m.admin_media_upload_files()}</Button>
						{/snippet}
					</EmptyState>
				</Card>
			{:else}
				<ul class="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4">
					{#each data.items as item (item.id)}
						<li
							class="border border-border rounded-lg overflow-hidden bg-card cursor-grab active:cursor-grabbing"
							draggable={canManage}
							ondragstart={(e) => onDragStart(e, item.id)}
						>
							<button
								type="button"
								class="aspect-square w-full bg-muted flex items-center justify-center focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
								onclick={() => openDetails(item)}
								tabindex="-1"
								aria-hidden="true"
							>
								{#if isImage(item.mimeType)}
									<img
										src={`/api/media/${item.id}`}
										alt={item.altText ?? item.filename}
										class="w-full h-full object-cover"
										loading="lazy"
									/>
								{:else}
									<span class="type-help text-muted-foreground p-2 text-center">{item.mimeType}</span>
								{/if}
							</button>
							<div class="p-2 space-y-1">
								<p class="type-caption type-medium truncate" title={item.filename}>{item.filename}</p>
								<p class="type-help text-muted-foreground">{fmtBytes(item.size)}</p>
								<Button
									type="button"
									variant="outline"
									size="sm"
									class="w-full"
									onclick={() => openDetails(item)}
									aria-label={m.admin_media_details_for({ name: item.filename })}
								>
									{m.admin_media_details()}
								</Button>
							</div>
						</li>
					{/each}
				</ul>
			{/if}
		</div>
	</div>
	</div>
</Page>

{#if detailsItem}
	{@const item = detailsItem}
	<Modal bind:open={detailsOpen} title={item.filename} description={fmtBytes(item.size)}>
		<div class="flex flex-col gap-[var(--admin-space-stack)]">
			{#if isImage(item.mimeType)}
				<img
					src={`/api/media/${item.id}`}
					alt={item.altText ?? ''}
					class="max-h-48 w-full rounded-[var(--admin-radius-control)] bg-muted object-contain"
				/>
			{/if}
			{#if canManage}
				<form
					id="media-details-form"
					method="POST"
					action="?/updateMedia"
					class="flex flex-col gap-[var(--admin-space-stack)]"
					use:enhance={() =>
						async ({ result, update }) => {
							await update();
							if (result.type === 'success') {
								detailsOpen = false;
								toast.success(m.admin_media_details_saved());
							}
						}}
				>
					<input type="hidden" name="id" value={item.id} />
					<FormField label={m.admin_media_alt_label()} help={m.admin_media_alt_help()}>
						{#snippet control(a)}
							<TextInput
								id={a.id}
								aria-describedby={a.describedBy}
								name="alt_text"
								value={item.altText ?? ''}
							/>
						{/snippet}
					</FormField>
					<FormField label={m.admin_media_folder_label()}>
						{#snippet control(a)}
							<Select id={a.id} name="folder_id" value={item.folderId ?? ''}>
								<option value="">{m.cms_media_folder_root()}</option>
								{#each folderOptions as opt (opt.id)}
									<option value={opt.id}>{opt.label}</option>
								{/each}
							</Select>
						{/snippet}
					</FormField>
				</form>
			{:else if item.altText}
				<p class="type-body">{item.altText}</p>
			{/if}
		</div>
		{#snippet footer()}
			<div class="flex w-full flex-wrap items-center justify-between gap-2">
				<div class="flex flex-wrap gap-2">
					<Button type="button" variant="ghost" onclick={() => copyId(item.id)} title={item.id}>
						{m.cms_media_copy_id()}
					</Button>
					{#if data.user?.role === 'super_admin' || data.user?.role === 'admin'}
						<Button
							type="button"
							variant="ghost"
							class="text-destructive hover:text-destructive"
							onclick={deleteFromDetails}
						>
							{m.cms_delete()}
						</Button>
					{/if}
				</div>
				{#if canManage}
					<Button type="submit" form="media-details-form">{m.cms_save()}</Button>
				{/if}
			</div>
		{/snippet}
	</Modal>
	<form
		bind:this={detailsDeleteForm}
		method="POST"
		action="?/delete"
		class="hidden"
		use:enhance={() =>
			async ({ result, update }) => {
				await update();
				if (result.type === 'success') {
					detailsOpen = false;
					announce(m.cms_media_deleted());
				}
			}}
	>
		<input type="hidden" name="id" value={item.id} />
	</form>
{/if}
