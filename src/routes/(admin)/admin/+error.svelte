<script lang="ts">
	/**
	 * Admin error page (404 for a disabled plugin route, 403 for a page the
	 * role can't open, 500s). Rendered inside the admin layout, so a
	 * signed-in user keeps the sidebar; signed-out (login/signup) errors get
	 * a minimal card with their own <main>.
	 */
	import { resolve } from '$app/paths';
	import { page } from '$app/state';
	import * as m from '$lib/paraglide/messages';
	import { PageShell } from '$lib/components/admin';
	import { Button } from '$lib/components/ui';

	const status = $derived(page.status);
	const signedIn = $derived(Boolean((page.data as { user?: unknown }).user));
	const title = $derived(
		status === 404
			? m.admin_error_404_title()
			: status === 403
				? m.admin_error_403_title()
				: m.admin_error_generic_title(),
	);
	const detail = $derived(
		status === 404
			? m.admin_error_404_body()
			: status === 403
				? m.admin_error_403_body()
				: m.admin_error_generic_body(),
	);
	// The thrown message is shown for 4xx (written by us, e.g. "Editors and
	// above can manage pages.") but not for 5xx, which may be internal.
	const message = $derived(status < 500 ? page.error?.message : undefined);

	function goBack() {
		history.back();
	}
</script>

<svelte:head>
	<title>{status} {title} — {m.cms_app_name()}</title>
	<meta name="robots" content="noindex,nofollow" />
</svelte:head>

{#snippet body()}
	<section class="mx-auto max-w-xl py-12 text-center" aria-labelledby="admin-error-title">
		<p class="text-5xl font-bold tracking-tight text-muted-foreground">{status}</p>
		<h1 id="admin-error-title" class="mt-4 text-2xl font-semibold tracking-tight">{title}</h1>
		<p class="mt-3 text-sm text-muted-foreground">{detail}</p>
		{#if message && message !== title}
			<p class="mt-2 text-sm text-muted-foreground">{message}</p>
		{/if}
		<div class="mt-8 flex flex-wrap items-center justify-center gap-3">
			{#if signedIn}
				<Button href={resolve('/(admin)/admin/dashboard')}>{m.admin_error_to_dashboard()}</Button>
			{:else}
				<Button href={resolve('/(admin)/admin/login')}>{m.admin_error_to_login()}</Button>
			{/if}
			<Button type="button" variant="outline" onclick={goBack}>{m.admin_error_go_back()}</Button>
		</div>
	</section>
{/snippet}

{#if signedIn}
	<!-- The admin layout already provides <main id="main-content">. -->
	<PageShell>{@render body()}</PageShell>
{:else}
	<main id="main-content" tabindex="-1" class="min-h-screen bg-background px-4 focus:outline-none">
		{@render body()}
	</main>
{/if}
