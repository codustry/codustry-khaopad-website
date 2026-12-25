<script lang="ts">
	import { enhance } from '$app/forms';
	import * as m from '$lib/paraglide/messages';
	import { Button, Card, CardContent } from '$lib/components/ui';
	import { PageShell, PageHeader } from '$lib/components/admin';
	import { PlugZap } from '@lucide/svelte';

	let {
		data
	}: {
		data: {
			grants: Array<{
				id: string;
				clientName: string;
				userName: string;
				scopes: string[];
				createdAt: string;
				lastUsedAt: string | null;
				callCount: number;
			}>;
			mcpUrl: string;
			showUser: boolean;
		};
	} = $props();
</script>

<svelte:head>
	<title>{m.mcp_connected_apps()}</title>
</svelte:head>

<PageShell>
	<PageHeader title={m.mcp_connected_apps()} description={m.mcp_connected_apps_help()} icon={PlugZap} />
	<div>
		<p class="text-sm">
			MCP URL: <code class="rounded bg-muted px-1.5 py-0.5 break-all">{data.mcpUrl}</code>
		</p>
	</div>

	{#if data.grants.length === 0}
		<Card><CardContent class="p-6 text-sm text-muted-foreground">{m.mcp_connected_apps_empty()}</CardContent></Card>
	{:else}
		<ul class="space-y-2">
			{#each data.grants as g (g.id)}
				<li>
					<Card>
						<CardContent class="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
							<div class="min-w-0 text-sm">
								<p class="font-medium break-words">{g.clientName}</p>
								<p class="text-muted-foreground">
									{#if data.showUser}{g.userName} · {/if}{g.scopes.join(', ')} · {m.mcp_last_used()}:
									{g.lastUsedAt ? new Date(g.lastUsedAt).toLocaleString() : m.mcp_never()} · {g.callCount}
								</p>
							</div>
							<form method="POST" action="?/revoke" use:enhance>
								<input type="hidden" name="id" value={g.id} />
								<Button type="submit" variant="outline" class="min-h-11 w-full sm:w-auto">{m.mcp_disconnect()}</Button>
							</form>
						</CardContent>
					</Card>
				</li>
			{/each}
		</ul>
	{/if}
</PageShell>
