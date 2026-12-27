<script lang="ts">
	/**
	 * The form builder: basics, the field list and the thank-you messages,
	 * as one form with one SaveBar (admin kit).
	 *
	 * Each field is a `Section` of the fields card rather than a bordered
	 * box inside it (cards are never nested). Reorder and delete are 44px
	 * icon buttons on phones.
	 */
	import { onMount } from 'svelte';
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { slugify } from '$lib/utils';
	import { Button } from '$lib/components/ui';
	import { fieldTypeLabel } from '$lib/components/admin/field-type-labels';
	import {
		Banner,
		Card,
		CheckboxRow,
		FormField,
		Inline,
		SaveBar,
		Section,
		Stack,
		SwitchRow,
		TextInput
	} from '$lib/components/admin/kit';
	import { DirtyState, guardUnsavedChanges, toast } from '$lib/components/admin';
	import { ArrowDown, ArrowUp, Plus, Trash2 } from '@lucide/svelte';
	import type { FormField as FormFieldDef, FormRecord } from '$lib/server/content/types';

	type Props = {
		existing?: FormRecord | null;
		formState?: {
			ok?: boolean;
			error?: string;
			/** The field the server rejected (0-based), and why. */
			fieldIndex?: number;
			fieldProblem?: string;
		} | null;
		action: string;
		/** Id of the <form>, so a header action can submit it. */
		id: string;
		saveLabel: string;
	};

	let { existing = null, formState = null, action, id, saveLabel }: Props = $props();

	// Seeded once from the record; the inputs own the values after that.
	// svelte-ignore state_referenced_locally
	let label = $state(existing?.label ?? '');
	// svelte-ignore state_referenced_locally
	let key = $state(existing?.key ?? '');
	// svelte-ignore state_referenced_locally
	let enabled = $state(existing?.enabled ?? true);
	// svelte-ignore state_referenced_locally
	let successEn = $state(existing?.successMessages.en ?? '');
	// svelte-ignore state_referenced_locally
	let successTh = $state(existing?.successMessages.th ?? '');
	// svelte-ignore state_referenced_locally
	let fields = $state<FormFieldDef[]>(
		existing?.fields ?? [
			{ name: 'name', kind: 'text', label: m.admin_form_default_name(), required: true },
			{ name: 'email', kind: 'email', label: m.admin_form_default_email(), required: true },
			{
				name: 'message',
				kind: 'textarea',
				label: m.admin_form_default_message(),
				required: true,
				rows: 4
			}
		]
	);

	const derivedKey = $derived(slugify(key || label));
	const isNew = $derived(!existing);

	const snapshot = $derived(JSON.stringify({ label, key, enabled, successEn, successTh, fields }));
	const dirty = new DirtyState('');
	onMount(() => dirty.reset(snapshot));
	$effect(() => dirty.update(snapshot));
	guardUnsavedChanges(() => dirty.dirty, m.admin_unsaved_changes());

	const KINDS: FormFieldDef['kind'][] = ['text', 'email', 'textarea', 'checkbox'];

	function addField(kind: FormFieldDef['kind']) {
		// Field names live in form-data, so they stay lowercase
		// alphanumeric + underscore; find a free one.
		let n: string = kind;
		let i = 2;
		while (fields.some((f) => f.name === n)) {
			n = `${kind}_${i++}`;
		}
		const fieldLabel = m.admin_form_new_field({ type: fieldTypeLabel(kind) });
		const field: FormFieldDef =
			kind === 'textarea'
				? { name: n, kind, label: fieldLabel, rows: 4 }
				: { name: n, kind, label: fieldLabel };
		fields = [...fields, field];
	}

	function removeField(idx: number) {
		fields = fields.filter((_, i) => i !== idx);
	}

	function moveField(idx: number, dir: -1 | 1) {
		const next = [...fields];
		const target = idx + dir;
		if (target < 0 || target >= next.length) return;
		[next[idx], next[target]] = [next[target], next[idx]];
		fields = next;
	}

	const fieldName = (f: FormFieldDef, i: number) => (f.label ?? '').trim() || `#${i + 1}`;
	/** The server named this field as the problem in the last save. */
	const fieldError = (i: number, problem: 'label' | 'name') =>
		formState?.fieldIndex === i && formState?.fieldProblem === problem;
</script>

<form
	{id}
	method="POST"
	{action}
	use:enhance={() => {
		dirty.beginSave();
		return async ({ result, update }) => {
			await update({ reset: false });
			if (result.type === 'success') {
				dirty.commit(snapshot);
				toast.success(m.admin_form_saved());
			} else {
				dirty.abortSave();
			}
		};
	}}
>
	<Stack gap="section">
		{#if formState?.error}
			<Banner tone="critical">{formState.error}</Banner>
		{/if}

		<Card title={m.cms_forms_basics()}>
			<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
				<FormField label={m.cms_forms_label()} required>
					{#snippet control(a)}
						<TextInput
							id={a.id}
							aria-describedby={a.describedBy}
							name="label"
							bind:value={label}
							required
						/>
					{/snippet}
				</FormField>
				<FormField
					label={m.cms_forms_key()}
					help={m.cms_forms_key_help({ usage: `/api/forms/${derivedKey || 'contact'}` })}
					required
				>
					{#snippet control(a)}
						<TextInput
							id={a.id}
							aria-describedby={a.describedBy}
							name="key"
							bind:value={key}
							placeholder={derivedKey || 'contact'}
							autocapitalize="off"
							spellcheck={false}
							required
							class="font-mono"
						/>
					{/snippet}
				</FormField>
			</div>
			<SwitchRow name="enabled" bind:checked={enabled} label={m.cms_forms_enabled_label()} />
		</Card>

		<Card title={m.cms_forms_fields()} flush>
			{#if fields.length === 0}
				<Section>
					<p class="type-body ink-subdued">{m.cms_forms_fields_empty()}</p>
				</Section>
			{:else}
				{#each fields as field, i (i)}
					<Section>
						<div class="flex items-center justify-between gap-2">
							<span class="type-subheading">{fieldTypeLabel(field.kind)}</span>
							<div class="flex items-center gap-1">
								<Button
									type="button"
									variant="ghost"
									size="icon"
									disabled={i === 0}
									onclick={() => moveField(i, -1)}
									aria-label={`${m.cms_forms_move_up()}: ${fieldName(field, i)}`}
									title={m.cms_forms_move_up()}
								>
									<ArrowUp aria-hidden="true" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									disabled={i === fields.length - 1}
									onclick={() => moveField(i, 1)}
									aria-label={`${m.cms_forms_move_down()}: ${fieldName(field, i)}`}
									title={m.cms_forms_move_down()}
								>
									<ArrowDown aria-hidden="true" />
								</Button>
								<Button
									type="button"
									variant="ghost"
									size="icon"
									class="text-destructive hover:text-destructive"
									onclick={() => removeField(i)}
									aria-label={`${m.cms_delete()}: ${fieldName(field, i)}`}
									title={m.cms_delete()}
								>
									<Trash2 aria-hidden="true" />
								</Button>
							</div>
						</div>
						<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
							<FormField
								label={m.cms_forms_field_label()}
								required
								error={fieldError(i, 'label') && !(field.label ?? '').trim()
									? m.admin_form_err_label_inline()
									: null}
							>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										aria-describedby={a.describedBy}
										bind:value={() => field.label ?? '', (v) => (field.label = String(v ?? ''))}
										aria-invalid={a.invalid || undefined}
										required
									/>
								{/snippet}
							</FormField>
							<FormField
								label={m.cms_forms_field_name()}
								help={m.admin_form_field_name_help()}
								required
								error={fieldError(i, 'name') && !(field.name ?? '').trim()
									? m.admin_form_err_name_inline()
									: null}
							>
								{#snippet control(a)}
									<TextInput
										id={a.id}
										aria-describedby={a.describedBy}
										bind:value={() => field.name ?? '', (v) => (field.name = String(v ?? ''))}
										aria-invalid={a.invalid || undefined}
										pattern="[A-Za-z0-9_\-]+"
										autocapitalize="off"
										spellcheck={false}
										required
										class="font-mono"
									/>
								{/snippet}
							</FormField>
						</div>
						<!-- A saved field may have no `required` key (older forms, API-made
						     forms): read it as false without writing it, so an untouched
						     save stores the field list exactly as it was. -->
						<CheckboxRow
							bind:checked={() => field.required ?? false, (v) => (field.required = v)}
							label={m.cms_forms_field_required()}
						/>
					</Section>
				{/each}
			{/if}
			<Section title={m.admin_form_add_field()}>
				<Inline>
					{#each KINDS as kind (kind)}
						<Button type="button" variant="outline" onclick={() => addField(kind)}>
							<Plus aria-hidden="true" />
							{fieldTypeLabel(kind)}
						</Button>
					{/each}
				</Inline>
			</Section>

			<!-- Field definitions go to the server as JSON. -->
			<input type="hidden" name="fields" value={JSON.stringify(fields)} />
		</Card>

		<Card title={m.cms_forms_success_messages()} description={m.cms_forms_success_help()}>
			<div class="grid gap-[var(--admin-space-stack)] md:grid-cols-2 [&>*]:min-w-0">
				<FormField label={m.admin_article_content_th()}>
					{#snippet control(a)}
						<TextInput id={a.id} name="success_th" bind:value={successTh} />
					{/snippet}
				</FormField>
				<FormField label={m.admin_article_content_en()}>
					{#snippet control(a)}
						<TextInput id={a.id} name="success_en" bind:value={successEn} />
					{/snippet}
				</FormField>
			</div>
		</Card>
	</Stack>

	<SaveBar
		dirty={dirty.dirty}
		saving={dirty.saving}
		formId={id}
		{saveLabel}
		alwaysVisible={isNew}
	/>
</form>
