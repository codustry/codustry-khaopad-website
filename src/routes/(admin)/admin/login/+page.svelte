<script lang="ts">
	import { resolve } from '$app/paths';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { submitEmailLogin, type LoginFailure } from './login-submit';
	import { Button, Input, Label, Card, CardContent } from '$lib/components/ui';
	import { ArrowRight, Sparkles } from '@lucide/svelte';

	let { data }: { data: { bootstrapNeeded?: boolean; next?: string | null } } = $props();

	let email = $state('');
	let password = $state('');
	let error = $state('');
	let loading = $state(false);

	const FAILURE_MESSAGE: Record<LoginFailure, () => string> = {
		invalid: m.admin_login_error_invalid,
		rate_limited: m.cms_rate_limited,
		unverified: m.admin_login_error_unverified,
		unknown: m.admin_login_error_unknown
	};

	// @ts-expect-error Svelte parser rejects `e: SubmitEvent`; `e` is the form submit event
	async function handleLogin(e) {
		if (!(e instanceof SubmitEvent)) return;
		loading = true;
		error = '';

		try {
			const result = await submitEmailLogin(e, { email, password });
			if (!result.ok) {
				error = FAILURE_MESSAGE[result.reason]();
				return;
			}
			window.location.href = data.next ?? '/admin/dashboard';
		} catch {
			error = m.admin_login_error_unknown();
		} finally {
			loading = false;
		}
	}
</script>

<svelte:head>
	<title>{m.cms_sign_in()} — {adminBrand()}</title>
</svelte:head>

<div class="grid min-h-screen lg:grid-cols-2">
	<!-- Left: brand panel (desktop only) -->
	<aside
		class="relative hidden flex-col justify-between overflow-hidden border-r border-border bg-sidebar-background p-10 text-sidebar-foreground lg:flex"
	>
		<!-- soft accent shapes -->
		<div
			aria-hidden="true"
			class="pointer-events-none absolute -left-24 -top-24 h-72 w-72 rounded-full bg-primary/5 blur-3xl"
		></div>
		<div
			aria-hidden="true"
			class="pointer-events-none absolute -bottom-24 -right-24 h-80 w-80 rounded-full bg-primary/10 blur-3xl"
		></div>

		<a href={resolve('/')} class="relative flex items-center gap-2.5">
			<span
				class="grid h-9 w-9 place-items-center rounded-md bg-primary font-bold text-primary-foreground"
			>
				ข
			</span>
			<span class="text-base font-semibold tracking-tight">{adminBrand()}</span>
		</a>

		<div class="relative max-w-md space-y-5">
			<div class="inline-flex items-center gap-2 rounded-full border border-border bg-background/60 px-3 py-1 text-xs font-medium backdrop-blur">
				<Sparkles class="h-3.5 w-3.5 text-primary" />
				<span class="text-muted-foreground">{adminBrand()}</span>
			</div>
			<h2 class="text-2xl font-semibold tracking-tight sm:text-3xl">
				{m.cms_sign_in_description()}
			</h2>
			<p class="text-sm leading-relaxed text-muted-foreground">
				{m.admin_auth_tagline()}
			</p>
		</div>

		<p class="relative text-xs text-muted-foreground">
			{m.admin_auth_footer({ year: new Date().getFullYear(), brand: adminBrand() })}
		</p>
	</aside>

	<!-- Right: form -->
	<section class="flex flex-col justify-center px-6 py-12 sm:px-12">
		<div class="mx-auto w-full max-w-sm">
			<!-- mobile brand -->
			<div class="mb-8 flex items-center gap-2.5 lg:hidden">
				<span
					class="grid h-9 w-9 place-items-center rounded-md bg-primary font-bold text-primary-foreground"
				>
					ข
				</span>
				<span class="text-base font-semibold tracking-tight">{adminBrand()}</span>
			</div>

			<div class="mb-6">
				<h1 class="text-2xl font-semibold tracking-tight">{m.cms_sign_in()}</h1>
				<p class="mt-1.5 text-sm text-muted-foreground">{m.cms_sign_in_description()}</p>
			</div>

			{#if data.bootstrapNeeded}
				<Card class="mb-5 border-dashed bg-muted/30">
					<CardContent class="p-4">
						<p class="text-sm">
							{m.admin_auth_no_admin()}
							<a href={resolve('/(admin)/admin/signup')} class="font-medium text-primary underline-offset-4 hover:underline"
								>{m.cms_sign_up()}</a
							>
						</p>
					</CardContent>
				</Card>
			{/if}

			<form onsubmit={handleLogin} class="space-y-4">
				{#if error}
					<div role="alert"
						class="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
					>
						{error}
					</div>
				{/if}

				<div class="space-y-1.5">
					<Label for="email">{m.cms_email()}</Label>
					<Input
						id="email"
						type="email"
						bind:value={email}
						required
						autocomplete="email"
						placeholder={m.admin_ph_admin_email()}
					/>
				</div>

				<div class="space-y-1.5">
					<div class="flex items-baseline justify-between gap-2">
						<Label for="password">{m.cms_password()}</Label>
						<a
							href={resolve('/(admin)/admin/forgot-password')}
							class="type-help ink-subdued -my-3 inline-flex min-h-11 items-center underline-offset-4 hover:text-foreground hover:underline md:my-0 md:min-h-0"
						>
							{m.cms_forgot_password_link()}
						</a>
					</div>
					<Input
						id="password"
						type="password"
						bind:value={password}
						required
						autocomplete="current-password"
					/>
				</div>

				<Button type="submit" disabled={loading} class="w-full">
					{loading ? m.cms_signing_in() : m.cms_sign_in()}
					<ArrowRight class="h-4 w-4" />
				</Button>
			</form>
		</div>
	</section>
</div>
