<script lang="ts">
	import { enhance } from '$app/forms';
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { getLocale } from '$lib/paraglide/runtime';
	import { formatDate } from '$lib/i18n/format';
	import { Avatar, Badge, Button, Card, Input, Label } from '$lib/components/ui';
	import { confirmSubmit, PageShell, PageHeader } from '$lib/components/admin';
	import { Select, TextInput } from '$lib/components/admin/kit';
	import { Users } from '@lucide/svelte';
	import type { UserRole } from '$lib/server/auth/types';
	import type { PageData } from './$types';

	let {
		data,
		form,
	}: {
		data: PageData;
		form:
			| {
					ok?: boolean;
					error?: string;
					invite?: { token: string; email: string; role: string; expiresAt: string };
			  }
			| null;
	} = $props();

	type Item = (typeof data.items)[number];

	const ROLES: ReadonlyArray<UserRole> = ['super_admin', 'admin', 'editor', 'author'];

	function roleLabel(r: UserRole): string {
		switch (r) {
			case 'super_admin':
				return m.cms_role_super_admin();
			case 'admin':
				return m.cms_role_admin();
			case 'editor':
				return m.cms_role_editor();
			case 'author':
				return m.cms_role_author();
			// Storefront shoppers (v3.17 D1). Not offered in ROLES —
			// user management is for staff; customers appear here only
			// if the list ever includes them.
			case 'customer':
				return m.cms_role_customer();
		}
	}

	function roleBadgeVariant(r: UserRole) {
		return r === 'super_admin' || r === 'admin' ? 'default' : 'secondary';
	}

	/**
	 * Mirrors the server-side `canManageUser` rules so the UI doesn't show
	 * controls that the action will reject. Three rules:
	 *   - You can't manage yourself
	 *   - Plain admins can't manage other admins
	 *   - Only super_admins can change a super_admin
	 */
	function canManage(item: Item): boolean {
		if (item.id === data.me.id) return false;
		if (item.role === 'super_admin' && data.me.role !== 'super_admin') return false;
		if (data.me.role === 'admin' && item.role === 'admin') return false;
		return true;
	}

	// Per-row "edit role" toggle so multiple users can be reviewed at once
	// without a global modal.
	let editingId = $state<string | null>(null);
	let pendingRole = $state<UserRole>('author');

	function startEdit(item: Item) {
		editingId = item.id;
		pendingRole = item.role;
	}
	function cancelEdit() {
		editingId = null;
	}

	// Invite form state
	const INVITE_ROLES: ReadonlyArray<'admin' | 'editor' | 'author'> = $derived(
		(data.me.role === 'super_admin'
			? ['admin', 'editor', 'author']
			: ['editor', 'author']) as ReadonlyArray<'admin' | 'editor' | 'author'>,
	);
	let inviteEmail = $state('');
	let inviteRole = $state<'admin' | 'editor' | 'author'>('author');
	let inviteCopied = $state(false);

	const origin = $derived(page.url.origin);
	const lastInviteUrl = $derived(
		form?.invite ? `${origin}/admin/invite/${form.invite.token}` : null,
	);

	function buildInviteUrl(token: string) {
		return `${origin}/admin/invite/${token}`;
	}

	async function copyInvite(url: string) {
		try {
			await navigator.clipboard.writeText(url);
			inviteCopied = true;
			setTimeout(() => (inviteCopied = false), 1500);
		} catch {
			// clipboard blocked — fall back to selecting the input
		}
	}
</script>

<svelte:head>
	<title>{m.cms_users()} — {adminBrand()}</title>
</svelte:head>

<PageShell width="default">
	<PageHeader title={m.cms_users()} description={m.cms_users_help()} icon={Users} />

	{#if form?.error}
		<div role="alert"
			class="mb-6 rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
		>
			{form.error}
		</div>
	{/if}

	<!-- Invite form: generates a one-shot signup link with a pre-assigned
	     role. The link itself is the bearer credential — share it via
	     whatever channel makes sense (chat, email). -->
	<Card class="mb-6">
		<div class="space-y-4 p-6">
			<div>
				<h2 class="text-base font-semibold">{m.cms_invite_title()}</h2>
				<p class="mt-1 text-sm text-muted-foreground">{m.cms_invite_help()}</p>
			</div>

			<form
				method="POST"
				action="?/invite"
				class="grid gap-3 sm:grid-cols-[1fr_180px_auto] sm:items-end"
				use:enhance={() => {
					return async ({ update }) => {
						await update();
						inviteEmail = '';
					};
				}}
			>
				<div class="space-y-1.5">
					<Label for="invite_email">{m.cms_user_email()}</Label>
					<Input
						id="invite_email"
						name="email"
						type="email"
						bind:value={inviteEmail}
						placeholder={m.admin_ph_teammate_email()}
						required
					/>
				</div>
				<div class="space-y-1.5">
					<Label for="invite_role">{m.cms_invite_role()}</Label>
					<Select id="invite_role" name="role" bind:value={inviteRole}>
						{#each INVITE_ROLES as r (r)}
							<option value={r}>{roleLabel(r)}</option>
						{/each}
					</Select>
				</div>
				<Button type="submit">{m.cms_invite_generate()}</Button>
			</form>

			{#if lastInviteUrl}
				<div class="flex flex-col gap-[var(--admin-space-field)]">
					<label for="invite_link" class="type-label">{m.cms_invite_link_ready()}</label>
					<div class="flex items-center gap-2">
						<TextInput
							id="invite_link"
							readonly
							value={lastInviteUrl}
							class="min-w-0 flex-1 font-mono"
							onclick={(e: MouseEvent) => (e.currentTarget as HTMLInputElement).select()}
						/>
						<Button type="button" variant="outline" onclick={() => copyInvite(lastInviteUrl!)}>
							{inviteCopied ? m.cms_invite_copied() : m.cms_invite_copy()}
						</Button>
					</div>
				</div>
			{/if}

			{#if data.invites.length > 0}
				<div class="flex flex-col gap-[var(--admin-space-field)] border-t border-border pt-4">
					<h3 class="type-subheading">{m.cms_invite_pending()}</h3>
					<ul class="divide-y divide-border">
						{#each data.invites as inv (inv.id)}
							{@const url = inv.token ? buildInviteUrl(inv.token) : null}
							<li class="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
								<!-- Wraps rather than truncating: on a phone the role and expiry were cut off. -->
								<div class="min-w-[12rem] flex-1">
									<div class="type-label break-all">{inv.email}</div>
									<div class="type-help ink-subdued">
										{roleLabel(inv.role as UserRole)} · {m.admin_users_invite_expires({ date: formatDate(inv.expiresAt, getLocale()) })}
									</div>
								</div>
								<!-- The link is only shown to its creator or a super admin. -->
								{#if url}
									<Button
										type="button"
										size="sm"
										variant="outline"
										onclick={() => copyInvite(url)}
									>
										{m.cms_invite_copy()}
									</Button>
								{/if}
								<form
									method="POST"
									action="?/revokeInvite"
									use:enhance={confirmSubmit({ title: m.cms_invite_revoke_confirm(), tone: 'critical' })}
								>
									<input type="hidden" name="id" value={inv.id} />
									<Button type="submit" size="sm" variant="ghost" class="text-destructive">
										{m.cms_invite_revoke()}
									</Button>
								</form>
							</li>
						{/each}
					</ul>
				</div>
			{/if}
		</div>
	</Card>

	<!-- User list -->
	{#if data.items.length === 1}
		<Card>
			<div class="p-6 text-sm text-muted-foreground">{m.cms_users_empty()}</div>
		</Card>
	{:else}
		<Card class="overflow-hidden p-0">
			<ul class="divide-y divide-border">
				{#each data.items as item (item.id)}
					{@const isMe = item.id === data.me.id}
					{@const editable = canManage(item)}
					<li class="flex flex-wrap items-center gap-4 p-4 sm:flex-nowrap">
						<Avatar name={item.name} src={item.image} size="md" />

						<div class="min-w-0 flex-1">
							<div class="flex flex-wrap items-center gap-2">
								<span class="truncate font-medium text-foreground">{item.name}</span>
								{#if isMe}
									<Badge variant="outline">{m.cms_user_self()}</Badge>
								{/if}
							</div>
							<div class="type-help ink-subdued truncate">{item.email}</div>
							<div class="type-help ink-subdued">
								{m.cms_user_joined()} {formatDate(item.createdAt, getLocale())}
							</div>
						</div>

						<!-- Role display / edit -->
						{#if editingId === item.id}
							<form
								method="POST"
								action="?/updateRole"
								class="flex items-center gap-2"
								use:enhance={() => {
									return async ({ update }) => {
										await update();
										editingId = null;
									};
								}}
							>
								<input type="hidden" name="id" value={item.id} />
								<Select
									name="role"
									bind:value={pendingRole}
									width="short"
									aria-label={m.cms_invite_role()}
								>
									{#each ROLES as role (role)}
										<!-- Only roles below your own can be granted (any for a super admin). -->
										{#if data.me.role === 'super_admin' || (role !== 'super_admin' && role !== 'admin')}
											<option value={role}>{roleLabel(role)}</option>
										{/if}
									{/each}
								</Select>
								<Button type="submit" size="sm">{m.cms_user_role_save()}</Button>
								<Button type="button" size="sm" variant="ghost" onclick={cancelEdit}>
									{m.cms_cancel()}
								</Button>
							</form>
						{:else}
							<Badge variant={roleBadgeVariant(item.role)}>{roleLabel(item.role)}</Badge>
						{/if}

						<!-- Actions -->
						<div class="flex items-center gap-1">
							{#if editable && editingId !== item.id}
								<Button
									type="button"
									size="sm"
									variant="outline"
									onclick={() => startEdit(item)}
								>
									{m.cms_user_change_role()}
								</Button>
								<form
									method="POST"
									action="?/delete"
									use:enhance={confirmSubmit({ title: m.admin_delete_named_confirm({ name: item.name }), body: m.cms_user_delete_confirm(), confirmLabel: m.cms_delete(), tone: 'critical' })}
								>
									<input type="hidden" name="id" value={item.id} />
									<Button type="submit" size="sm" variant="ghost" class="text-destructive">
										{m.cms_user_delete()}
									</Button>
								</form>
							{/if}
						</div>
					</li>
				{/each}
			</ul>
		</Card>
	{/if}
</PageShell>
