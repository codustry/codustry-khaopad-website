<script lang="ts">
	import * as m from '$lib/paraglide/messages';
	import { Button, Card, CardContent } from '$lib/components/ui';
	import { PageShell, PageHeader } from '$lib/components/admin';
	import { PlugZap } from '@lucide/svelte';

	let {
		data,
		form
	}: {
		form?: { redirectTo?: string; redirectHost?: string } | null;
		data: {
			clientName: string;
			redirectHost: string;
			scopes: string[];
			userName: string;
			userRole: string;
			site: string;
			query: string;
		};
	} = $props();

	const canWrite = $derived(data.scopes.includes('mcp:write'));

	// After Allow/Deny the server hands back the client's redirect URL;
	// navigate there (a form-action CSP would block a server redirect).
	$effect(() => {
		if (form?.redirectTo) window.location.href = form.redirectTo;
	});
</script>

<svelte:head>
	<title>{m.mcp_consent_title()} — {data.clientName}</title>
</svelte:head>

<PageShell width="form">
	<PageHeader title={m.mcp_consent_heading({ client: data.clientName })} description={data.site} icon={PlugZap} />
	<Card class="w-full">
		<CardContent class="space-y-5 p-6">
			<div class="space-y-2 text-sm">
				<p>{m.mcp_consent_acts_as({ name: data.userName, role: data.userRole })}</p>
				<ul class="list-disc space-y-1 ps-5">
					<li>{m.mcp_consent_read()}</li>
					{#if canWrite}
						<li>{m.mcp_consent_write()}</li>
					{/if}
				</ul>
				<p class="text-muted-foreground">{m.mcp_consent_redirect({ host: data.redirectHost })}</p>
				<p class="text-muted-foreground">{m.mcp_consent_revoke()}</p>
			</div>

			{#if form?.redirectTo}
				<p class="text-sm" role="status">
					{m.mcp_consent_returning({ host: form.redirectHost ?? '' })}
					<!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external: the OAuth client's registered redirect URI -->
					<a class="underline" href={form.redirectTo}>{m.mcp_consent_continue()}</a>
				</p>
			{:else}
				<form method="POST" class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
					<Button type="submit" formaction="?/deny&{data.query}" variant="outline" class="min-h-11">
						{m.mcp_consent_deny()}
					</Button>
					<Button type="submit" formaction="?/approve&{data.query}" class="min-h-11">
						{m.mcp_consent_allow()}
					</Button>
				</form>
			{/if}
		</CardContent>
	</Card>
</PageShell>
