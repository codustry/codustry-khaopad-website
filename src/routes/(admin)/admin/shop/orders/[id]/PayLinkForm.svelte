<script lang="ts">
	/**
	 * PR 8: "Copy pay link". The server makes the link on request (admin+,
	 * audit-logged): the customer order page carrying the order's signed
	 * pay-link token, usable while the order awaits payment.
	 */
	import { enhance } from '$app/forms';
	import { Check, Copy, Link } from '@lucide/svelte';
	import { Button } from '$lib/components/ui';
	import * as m from '$lib/paraglide/messages';

	let {
		locales,
		link,
		error
	}: { locales: readonly string[]; link: string | null; error: string | null } = $props();

	let busy = $state(false);
	let copied = $state(false);
	let field: HTMLInputElement | undefined = $state();

	async function copy(text: string) {
		try {
			await navigator.clipboard.writeText(text);
			copied = true;
		} catch {
			// No clipboard permission: select it so staff can copy by hand.
			field?.select();
			copied = false;
		}
	}

	const LOCALE_LABEL: Record<string, string> = { en: 'English', th: 'ไทย' };
</script>

<form
	method="POST"
	action="?/payLink"
	class="flex flex-wrap items-end gap-2"
	use:enhance={() => {
		busy = true;
		copied = false;
		return async ({ result, update }) => {
			await update({ reset: false });
			busy = false;
			if (result.type === 'success' && typeof result.data?.payLink === 'string') {
				await copy(result.data.payLink);
			}
		};
	}}
>
	{#if locales.length > 1}
		<label class="type-help grid gap-1 text-muted-foreground">
			{m.shop_pay_link_language()}
			<select
				name="locale"
				class="type-control h-11 rounded-md border border-input bg-background px-2 text-foreground md:h-8 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
			>
				{#each locales as l (l)}
					<option value={l}>{LOCALE_LABEL[l] ?? l}</option>
				{/each}
			</select>
		</label>
	{:else}
		<input type="hidden" name="locale" value={locales[0] ?? 'en'} />
	{/if}
	<Button type="submit" size="sm" variant="outline" disabled={busy}>
		<Link class="h-3.5 w-3.5" aria-hidden="true" />
		{m.shop_pay_link_copy()}
	</Button>
</form>

{#if link}
	<div class="grid gap-1">
		<div class="flex gap-2">
			<input
				bind:this={field}
				readonly
				value={link}
				aria-label={m.shop_pay_link_field()}
				class="type-caption h-11 min-w-0 flex-1 rounded-md md:h-8 border border-input bg-muted/40 px-2 font-mono focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
				onfocus={(e) => e.currentTarget.select()}
			/>
			<Button type="button" size="sm" variant="outline" onclick={() => copy(link)}>
				{#if copied}
					<Check class="h-3.5 w-3.5" aria-hidden="true" />
				{:else}
					<Copy class="h-3.5 w-3.5" aria-hidden="true" />
				{/if}
				<span class="sr-only">{m.shop_pay_link_copy_again()}</span>
			</Button>
		</div>
		<p role="status" class="type-help text-muted-foreground">
			{copied ? m.shop_pay_link_copied() : m.shop_pay_link_ready()}
			{m.shop_pay_link_note()}
		</p>
	</div>
{/if}
{#if error}
	<p role="alert" class="type-caption text-[color:var(--admin-critical-text)]">{error}</p>
{/if}
