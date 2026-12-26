<script lang="ts">
	import { enhance } from '$app/forms';
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { getLocale } from '$lib/paraglide/runtime';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { formatDateTime } from '$lib/i18n/format';
	import { Button } from '$lib/components/ui';
	import { Page, Card, Badge, DescriptionList, EmptyState, Inline } from '$lib/components/admin/kit';
	import { confirmAction, confirmSubmit } from '$lib/components/admin';
	import { Trash2 } from '@lucide/svelte';
	import FormEditor from '../FormEditor.svelte';
	import { submissionEntries } from '../submission-entries';
	import type { FormRecord, FormSubmissionRecord } from '$lib/server/content/types';

	let {
		data,
		form
	}: {
		data: { form: FormRecord; submissions: FormSubmissionRecord[] };
		form: { ok?: boolean; error?: string } | null;
	} = $props();

	const STATUSES = ['new', 'read', 'spam', 'archived'] as const;
	const STATUS_LABEL: Record<string, () => string> = {
		new: m.admin_submission_status_new,
		read: m.admin_submission_status_read,
		spam: m.status_spam,
		archived: m.status_archived
	};
	const statusLabel = (s: string) => STATUS_LABEL[s]?.() ?? s;

	let deleteForm = $state<HTMLFormElement | null>(null);

	async function deleteThisForm() {
		const ok = await confirmAction({
			title: m.admin_delete_named_confirm({ name: data.form.label }),
			body: m.admin_delete_form_body(),
			confirmLabel: m.cms_delete(),
			tone: 'critical'
		});
		if (ok) deleteForm?.requestSubmit();
	}

	const summary = (s: FormSubmissionRecord) =>
		submissionEntries(data.form.fields, s.data)
			.filter((e) => e.value)
			.slice(0, 2)
			.map((e) => e.value)
			.join(' · ');
</script>

<svelte:head>
	<title>{data.form.label} — {adminBrand()}</title>
</svelte:head>

<form bind:this={deleteForm} method="POST" action="?/delete" class="hidden" use:enhance></form>

<Page
	title={data.form.label}
	width="default"
	backHref={resolve('/(admin)/admin/forms')}
	backLabel={m.cms_back_to_forms()}
	primaryAction={{ label: m.cms_save(), form: 'form-editor' }}
	moreActions={[
		{ label: m.cms_delete(), onSelect: deleteThisForm, icon: Trash2, tone: 'critical' }
	]}
>
	{#snippet titleMeta()}
		<Badge
			status={data.form.enabled ? 'active' : 'draft'}
			label={data.form.enabled ? m.status_active() : m.cms_forms_disabled()}
			tone={data.form.enabled ? 'success' : 'neutral'}
		/>
	{/snippet}

	<FormEditor
		id="form-editor"
		existing={data.form}
		formState={form}
		action="?/save"
		saveLabel={m.cms_save()}
	/>

	<Card
		class="mt-[var(--admin-space-section)]"
		title={m.admin_forms_submissions_count({ count: String(data.submissions.length) })}
		flush
	>
		{#if data.submissions.length === 0}
			<EmptyState class="border-0" title={m.cms_forms_submissions_empty()} />
		{:else}
			<ul class="divide-y divide-border">
				{#each data.submissions as s (s.id)}
					<li>
						<details class="group">
							<summary
								class="flex min-h-[var(--admin-row-h)] cursor-pointer list-none items-center gap-3 px-[var(--admin-space-card)] py-2.5 hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring [&::-webkit-details-marker]:hidden"
							>
								<div class="min-w-0 flex-1">
									<div class="type-label truncate">{summary(s) || '—'}</div>
									<div class="type-help ink-subdued tabular-nums">
										{formatDateTime(s.submittedAt, getLocale())}
									</div>
								</div>
								<Badge domain="submission" status={s.status} />
							</summary>
							<div class="flex flex-col gap-[var(--admin-space-stack)] px-[var(--admin-space-card)] pb-[var(--admin-space-card)]">
								<DescriptionList items={submissionEntries(data.form.fields, s.data).map((e) => ({ term: e.label, value: e.value }))} />
								<Inline>
									{#each STATUSES as status (status)}
										{#if s.status !== status}
											<form method="POST" action="?/setSubmissionStatus" use:enhance>
												<input type="hidden" name="submission_id" value={s.id} />
												<input type="hidden" name="status" value={status} />
												<Button type="submit" variant="outline" size="sm">
													{m.admin_submission_mark({ status: statusLabel(status) })}
												</Button>
											</form>
										{/if}
									{/each}
									<form
										method="POST"
										action="?/deleteSubmission"
										use:enhance={confirmSubmit({
											title: m.admin_delete_submission_confirm(),
											body: m.admin_delete_cannot_undo(),
											confirmLabel: m.cms_delete(),
											tone: 'critical'
										})}
									>
										<input type="hidden" name="submission_id" value={s.id} />
										<Button type="submit" variant="ghost" size="sm" class="text-destructive hover:text-destructive">
											{m.cms_delete()}
										</Button>
									</form>
								</Inline>
							</div>
						</details>
					</li>
				{/each}
			</ul>
		{/if}
	</Card>
</Page>
