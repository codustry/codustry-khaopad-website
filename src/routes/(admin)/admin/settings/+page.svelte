<script lang="ts">
	import { enhance } from '$app/forms';
	import { onMount } from 'svelte';
	import * as m from '$lib/paraglide/messages';
	import { adminBrand } from '$lib/components/admin/admin-title';
	import { applyTitleTemplate } from '$lib/seo/title-template';
	import { Input, Label } from '$lib/components/ui';
	import {
		Banner,
		Card,
		PageShell,
		PageHeader,
		SaveBar,
		SwitchRow,
		Select,
		DirtyState,
		guardUnsavedChanges
	} from '$lib/components/admin';
	import { Settings } from '@lucide/svelte';
	import SettingsHub from '$lib/components/admin/SettingsHub.svelte';
	import type { PageData } from './$types';

	let { data, form }: { data: PageData; form: { ok?: boolean; error?: string } | null } =
		$props();

	// Settings is a singleton (no route params), so `data` can only change via
	// invalidation after our own save — seeding the form once is intended, and
	// re-seeding would clobber in-progress edits.
	// svelte-ignore state_referenced_locally
	let siteName = $state(data.settings.siteName ?? '');
	// svelte-ignore state_referenced_locally
	let seoTitleTemplate = $state((data.settings.seoTitleTemplate as string | undefined) ?? '');
	const titleTemplatePreview = $derived(
		applyTitleTemplate(m.cms_settings_title_template_sample(), {
			template: seoTitleTemplate,
			siteName
		})
	);
	// svelte-ignore state_referenced_locally
	let defaultLocale = $state<string>(data.settings.defaultLocale);
	// svelte-ignore state_referenced_locally
	let supportedLocales = $state(
		(data.settings.supportedLocales ?? []).join(','),
	);
	// svelte-ignore state_referenced_locally
	let cdnBaseUrl = $state(data.settings.cdnBaseUrl ?? '');
	// svelte-ignore state_referenced_locally
	let cfaToken = $state((data.settings.cfaToken as string | undefined) ?? '');
	// v2.0b newsletter (all optional)
	// svelte-ignore state_referenced_locally
	let newsletterResendKey = $state(
		(data.settings['newsletter.resendKey'] as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let newsletterSender = $state(
		(data.settings['newsletter.senderAddress'] as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let newsletterAllowSingle = $state(
		(data.settings['newsletter.allowSingleOptIn'] as boolean | undefined) ?? false,
	);
	// v2.0c — site-wide comments kill switch. Defaults to false.
	// svelte-ignore state_referenced_locally
	let commentsEnabled = $state(
		(data.settings.commentsEnabled as boolean | undefined) ?? false,
	);
	// #199 — anonymous install telemetry. Default OFF: absent means the
	// operator has never opted in, and we treat "never decided" as no.
	let telemetryEnabled = $state(
		(data.settings.telemetryEnabled as boolean | undefined) ?? false,
	);
	/**
	 * #193 — opt-in plugin switches, one per installed OPTIONAL plugin.
	 *
	 * Keyed by slug rather than a per-plugin `let`, because the catalogue
	 * comes from the manifests: a downstream that ships its own optional
	 * plugin gets a working switch without touching this file.
	 */
	// svelte-ignore state_referenced_locally
	let featureEnabled = $state<Record<string, boolean>>(
		Object.fromEntries(
			data.optionalPlugins.map((p) => [
				p.slug,
				// Widened to string[]: the settings load types the enabled set
				// as the OptionalPluginSlug union, while the catalogue's slugs
				// are plain strings off the manifests.
				(data.enabledPlugins as readonly string[]).includes(p.slug),
			]),
		),
	);

	/** Per-plugin explanation. Falls back to the manifest description
	 *  for a plugin core has no localized copy for. */
	function featureHelp(slug: string, description: string): string {
		return slug === 'shop' ? m.cms_settings_features_shop_help() : description;
	}
	/** Localized plugin name; the manifest name is the fallback. */
	function featureName(slug: string, name: string): string {
		return slug === 'shop' ? m.admin_plugin_shop_name() : name;
	}
	// v3.16 (C4) — operator email for new-paid-order notifications.
	// svelte-ignore state_referenced_locally
	let shopNotifyEmail = $state(
		(data.settings.shopNotifyEmail as string | undefined) ?? '',
	);
	// v3.17 (D5) — merchant tax identity for the finance report header
	// (ใบกำกับภาษี groundwork).
	// svelte-ignore state_referenced_locally
	let merchantLegalName = $state(
		(data.settings.merchantLegalName as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let merchantTaxId = $state(
		(data.settings.merchantTaxId as string | undefined) ?? '',
	);
	// v3.17 (D6) — design settings: primary color, header logo, hero copy.
	// svelte-ignore state_referenced_locally
	let themePrimaryColor = $state(
		(data.settings.themePrimaryColor as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let themeLogoMediaId = $state(
		(data.settings.themeLogoMediaId as string | undefined) ?? '',
	);
	// #174 Step 5 — theme tokens promoted from CSS into config.
	// svelte-ignore state_referenced_locally
	let themeBackgroundColor = $state(
		(data.settings.themeBackgroundColor as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let themeForegroundColor = $state(
		(data.settings.themeForegroundColor as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let themeAccentColor = $state(
		(data.settings.themeAccentColor as string | undefined) ?? '',
	);
	// svelte-ignore state_referenced_locally
	let themeRadius = $state((data.settings.themeRadius as string | undefined) ?? '');
	// svelte-ignore state_referenced_locally
	let themeFontDisplay = $state(
		(data.settings.themeFontDisplay as string | undefined) ?? '',
	);
	const heroTitle = (data.settings.homepageHeroTitle ?? {}) as Record<string, string>;
	const heroSubtitle = (data.settings.homepageHeroSubtitle ?? {}) as Record<string, string>;
	let heroTitleEn = $state(heroTitle.en ?? '');
	let heroTitleTh = $state(heroTitle.th ?? '');
	let heroSubtitleEn = $state(heroSubtitle.en ?? '');
	let heroSubtitleTh = $state(heroSubtitle.th ?? '');
	let saving = $state(false);

	// SaveBar + dirty-guard wiring (#160 C8). The snapshot serialises the
	// form's live FormData rather than listing fields by hand, so a field
	// added to this page is tracked automatically — no snapshot edit to
	// forget (which would leave the new field unable to surface the bar).
	let formEl = $state<HTMLFormElement | null>(null);
	const dirty = new DirtyState('');
	function snapshotForm(): string {
		if (!formEl) return '';
		const entries = [...new FormData(formEl).entries()].map(([k, v]) => [
			k,
			typeof v === 'string' ? v : v.name,
		]);
		return JSON.stringify(entries);
	}
	onMount(() => dirty.reset(snapshotForm()));
	guardUnsavedChanges(() => dirty.dirty, m.admin_leave_confirm());
</script>

<svelte:head>
	<title>{m.cms_settings()} — {adminBrand()}</title>
</svelte:head>

<PageShell width="form">
	<PageHeader
		title={m.cms_settings()}
		description={m.cms_settings_help()}
		icon={Settings}
	/>

	<!-- Users, content model, integrations, audit: the old Administration group. -->
	<SettingsHub role={data.user?.role ?? ''} enabledPlugins={data.enabledPlugins ?? []} />

	<h2 class="type-heading mb-3">{m.admin_settings_hub_store()}</h2>

	<form
		method="POST"
		class="space-y-[var(--admin-space-section)]"
		bind:this={formEl}
		oninput={() => dirty.update(snapshotForm())}
		onchange={() => dirty.update(snapshotForm())}
		use:enhance={() => {
			saving = true;
			dirty.beginSave();
			return async ({ update, result }) => {
				await update();
				saving = false;
				if (result.type === 'success' || result.type === 'redirect') {
					dirty.commit(snapshotForm());
				} else {
					dirty.abortSave();
				}
			};
		}}
	>
		{#if form?.error}
			<Banner tone="critical">{form.error}</Banner>
		{/if}
		{#if form?.ok}
			<Banner tone="success">{m.cms_settings_saved()}</Banner>
		{/if}

		<Card title={m.cms_settings()}>
				<div class="space-y-1.5">
					<Label for="site_name">{m.cms_settings_site_name()}</Label>
					<Input id="site_name" name="site_name" bind:value={siteName} required />
					<p class="type-help text-muted-foreground">{m.cms_settings_site_name_help()}</p>
				</div>

				<div class="space-y-1.5">
					<Label for="seo_title_template">{m.cms_settings_title_template()}</Label>
					<Input
						id="seo_title_template"
						name="seo_title_template"
						bind:value={seoTitleTemplate}
						maxlength={120}
						placeholder={'{title} | {site}'}
						aria-describedby="seo_title_template_help"
					/>
					<p id="seo_title_template_help" class="type-help text-muted-foreground">
						{m.cms_settings_title_template_help({ titleToken: '{title}', siteToken: '{site}' })}
					</p>
					<p class="type-help text-muted-foreground" aria-live="polite">
						{m.cms_settings_title_template_preview()}
						<span class="font-medium text-foreground">{titleTemplatePreview}</span>
					</p>
				</div>

				<div class="space-y-1.5">
					<Label for="default_locale">{m.cms_settings_default_locale()}</Label>
					<Select id="default_locale" name="default_locale" bind:value={defaultLocale} width="medium">
						<option value="en">{m.admin_article_content_en()} (en)</option>
						<option value="th">{m.admin_article_content_th()} (th)</option>
					</Select>
					<p class="type-help text-muted-foreground">{m.cms_settings_default_locale_help()}</p>
				</div>

				<div class="space-y-1.5">
					<Label for="supported_locales">{m.cms_settings_supported_locales()}</Label>
					<Input
						id="supported_locales"
						name="supported_locales"
						bind:value={supportedLocales}
						placeholder="en,th"
					/>
					<p class="type-help text-muted-foreground">{m.cms_settings_supported_locales_help()}</p>
				</div>

				<div class="space-y-1.5">
					<Label for="cdn_base_url">{m.cms_settings_cdn_base_url()}</Label>
					<Input
						id="cdn_base_url"
						name="cdn_base_url"
						bind:value={cdnBaseUrl}
						placeholder={m.admin_ph_cdn_url()}
					/>
					<p class="type-help text-muted-foreground">{m.cms_settings_cdn_base_url_help()}</p>
				</div>

				<div class="space-y-1.5">
					<Label for="cfa_token">{m.cms_settings_cfa_token()}</Label>
					<Input
						id="cfa_token"
						name="cfa_token"
						bind:value={cfaToken}
						placeholder="abc123…"
						class="font-mono"
					/>
					<p class="type-help text-muted-foreground">{m.cms_settings_cfa_token_help()}</p>
				</div>
			</Card>

		<Card title={m.cms_settings_newsletter()}>
				<p class="type-help text-muted-foreground">{m.cms_settings_newsletter_help()}</p>
				<div class="space-y-1.5">
					<Label for="newsletter_resend_key">{m.cms_settings_newsletter_resend_key()}</Label>
					<Input
						id="newsletter_resend_key"
						name="newsletter_resend_key"
						bind:value={newsletterResendKey}
						placeholder="re_..."
						class="font-mono"
					/>
					<p class="type-help text-muted-foreground">
						{m.cms_settings_newsletter_resend_key_help()}
					</p>
				</div>
				<div class="space-y-1.5">
					<Label for="newsletter_sender">{m.cms_settings_newsletter_sender()}</Label>
					<Input
						id="newsletter_sender"
						name="newsletter_sender"
						bind:value={newsletterSender}
						placeholder={m.admin_ph_sender()}
					/>
					<p class="type-help text-muted-foreground">
						{m.cms_settings_newsletter_sender_help()}
					</p>
				</div>
				<SwitchRow
					id="newsletter_allow_single_opt_in"
					name="newsletter_allow_single_opt_in"
					bind:checked={newsletterAllowSingle}
					label={m.cms_settings_newsletter_allow_single()}
					description={m.cms_settings_newsletter_allow_single_help()}
				/>
			</Card>

		<!--
			#193 — Features. Sits inside the same form as every other
			setting so it shares the SaveBar and dirty-tracking; a
			separate named action would have forced the page's single
			`default` action to be renamed, breaking every other field.
		-->
		<Card title={m.cms_settings_features()}>
				<p class="type-help text-muted-foreground">{m.cms_settings_features_help()}</p>
				{#if data.optionalPlugins.length === 0}
					<p class="type-body text-muted-foreground">{m.cms_settings_features_empty()}</p>
				{:else}
					{#each data.optionalPlugins as plugin (plugin.slug)}
						<SwitchRow
							id={`feature_${plugin.slug}`}
							name={`feature_${plugin.slug}`}
							bind:checked={featureEnabled[plugin.slug]}
							label={featureName(plugin.slug, plugin.name)}
							description={featureHelp(plugin.slug, plugin.description)}
						/>
					{/each}
				{/if}
			</Card>

		<Card title={m.cms_settings_comments()}>
				<p class="type-help text-muted-foreground">{m.cms_settings_comments_help()}</p>
				<SwitchRow
					id="comments_enabled"
					name="comments_enabled"
					bind:checked={commentsEnabled}
					label={m.cms_settings_comments_enabled()}
					description={m.cms_settings_comments_enabled_help()}
				/>
			</Card>

		<!--
			#199 — anonymous install telemetry. Off by default and stated
			as such in the card, because a toggle whose default the
			operator has to guess is not really an opt-in.
		-->
		<Card title={m.cms_settings_telemetry()}>
				<p class="type-help text-muted-foreground">{m.cms_settings_telemetry_help()}</p>
				<SwitchRow
					id="telemetry_enabled"
					name="telemetry_enabled"
					bind:checked={telemetryEnabled}
					label={m.cms_settings_telemetry_enabled()}
					description={m.cms_settings_telemetry_enabled_help()}
				/>
			</Card>

		<!-- v3.16 C4 — shop order notifications. -->
		<Card title={m.admin_settings_shop_notifications()}>
				<p class="type-help text-muted-foreground">
					{m.admin_settings_shop_notifications_help()}
				</p>
				<div class="space-y-1.5">
					<Label for="shop_notify_email">{m.admin_settings_shop_notify_email()}</Label>
					<Input
						id="shop_notify_email"
						name="shop_notify_email"
						type="email"
						bind:value={shopNotifyEmail}
						placeholder={m.admin_ph_orders_email()}
					/>
					<p class="type-help text-muted-foreground">
						{m.admin_settings_shop_notify_email_help()}
					</p>
				</div>
			</Card>

		<!-- v3.17 D5 — merchant tax identity, shown on /admin/reports. -->
		<Card title={m.admin_settings_merchant_tax()}>
				<p class="type-help text-muted-foreground">
					{m.admin_settings_merchant_tax_help()}
				</p>
				<div class="space-y-1.5">
					<Label for="merchant_legal_name">{m.admin_settings_merchant_legal_name()}</Label>
					<Input
						id="merchant_legal_name"
						name="merchant_legal_name"
						bind:value={merchantLegalName}
						placeholder="บริษัท ตัวอย่าง จำกัด"
					/>
				</div>
				<div class="space-y-1.5">
					<Label for="merchant_tax_id">{m.admin_settings_merchant_tax_id()}</Label>
					<Input
						id="merchant_tax_id"
						name="merchant_tax_id"
						bind:value={merchantTaxId}
						placeholder="0-0000-00000-00-0"
					/>
				</div>
			</Card>

		<!-- v3.17 D6 — design settings. Two stores must be able to look
		     different: the color lands on --color-primary via an inline
		     style in the (www) layout; the logo renders in the header;
		     the hero copy replaces the homepage defaults per locale. -->
		<Card title={m.admin_settings_design()}>
				<p class="type-help text-muted-foreground">
					{m.admin_settings_design_help()}
				</p>
				<div class="space-y-1.5">
					<Label for="theme_primary_color">{m.admin_settings_primary_color()}</Label>
					<div class="flex items-center gap-2">
						<input
							type="color"
							aria-label={m.admin_settings_color_picker({ name: m.admin_settings_primary_color() })}
							value={/^#[0-9a-fA-F]{6}$/.test(themePrimaryColor)
								? themePrimaryColor
								: '#1f1f24'}
							oninput={(e) => (themePrimaryColor = e.currentTarget.value)}
							class="h-11 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-1 md:h-9"
						/>
						<Input
							id="theme_primary_color"
							name="theme_primary_color"
							bind:value={themePrimaryColor}
							placeholder="#1a73e8"
							class="font-mono"
						/>
					</div>
					<p class="type-help text-muted-foreground">
						{m.admin_settings_primary_color_help()}
					</p>
				</div>
				<!-- #174 Step 5 — theme tokens. Same idiom as the primary color
				     above: picker + hex input for colors, plain inputs for the
				     radius and font. -->
				<div class="grid gap-4 sm:grid-cols-3">
					<div class="space-y-1.5">
						<Label for="theme_background_color">{m.cms_settings_theme_background()}</Label>
						<div class="flex items-center gap-2">
							<input
								type="color"
								aria-label={m.admin_settings_color_picker({ name: m.cms_settings_theme_background() })}
								value={/^#[0-9a-fA-F]{6}$/.test(themeBackgroundColor)
									? themeBackgroundColor
									: '#ffffff'}
								oninput={(e) => (themeBackgroundColor = e.currentTarget.value)}
								class="h-11 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-1 md:h-9"
							/>
							<Input
								id="theme_background_color"
								name="theme_background_color"
								bind:value={themeBackgroundColor}
								placeholder="#ffffff"
								class="font-mono"
							/>
						</div>
					</div>
					<div class="space-y-1.5">
						<Label for="theme_foreground_color">{m.cms_settings_theme_foreground()}</Label>
						<div class="flex items-center gap-2">
							<input
								type="color"
								aria-label={m.admin_settings_color_picker({ name: m.cms_settings_theme_foreground() })}
								value={/^#[0-9a-fA-F]{6}$/.test(themeForegroundColor)
									? themeForegroundColor
									: '#252525'}
								oninput={(e) => (themeForegroundColor = e.currentTarget.value)}
								class="h-11 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-1 md:h-9"
							/>
							<Input
								id="theme_foreground_color"
								name="theme_foreground_color"
								bind:value={themeForegroundColor}
								placeholder="#252525"
								class="font-mono"
							/>
						</div>
					</div>
					<div class="space-y-1.5">
						<Label for="theme_accent_color">{m.cms_settings_theme_accent()}</Label>
						<div class="flex items-center gap-2">
							<input
								type="color"
								aria-label={m.admin_settings_color_picker({ name: m.cms_settings_theme_accent() })}
								value={/^#[0-9a-fA-F]{6}$/.test(themeAccentColor)
									? themeAccentColor
									: '#f7f7f7'}
								oninput={(e) => (themeAccentColor = e.currentTarget.value)}
								class="h-11 w-12 shrink-0 cursor-pointer rounded-md border border-input bg-transparent p-1 md:h-9"
							/>
							<Input
								id="theme_accent_color"
								name="theme_accent_color"
								bind:value={themeAccentColor}
								placeholder="#f7f7f7"
								class="font-mono"
							/>
						</div>
					</div>
				</div>
				<p class="type-help text-muted-foreground">
					{m.cms_settings_theme_background_help()}
					{m.cms_settings_theme_foreground_help()}
					{m.cms_settings_theme_accent_help()}
				</p>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="theme_radius">{m.cms_settings_theme_radius()}</Label>
						<Input
							id="theme_radius"
							name="theme_radius"
							bind:value={themeRadius}
							placeholder="10px"
							class="font-mono"
						/>
						<p class="type-help text-muted-foreground">
							{m.cms_settings_theme_radius_help()}
						</p>
					</div>
					<div class="space-y-1.5">
						<Label for="theme_font_display">{m.cms_settings_theme_font_display()}</Label>
						<Input
							id="theme_font_display"
							name="theme_font_display"
							bind:value={themeFontDisplay}
							placeholder={m.admin_ph_font_display()}
						/>
						<p class="type-help text-muted-foreground">
							{m.cms_settings_theme_font_display_help()}
						</p>
					</div>
				</div>
				<div class="space-y-1.5">
					<Label for="theme_logo_media_id">{m.admin_settings_logo_media_id()}</Label>
					<Input
						id="theme_logo_media_id"
						name="theme_logo_media_id"
						bind:value={themeLogoMediaId}
						placeholder="V1StGXR8_Z5jdHi6B-myT"
						class="font-mono"
					/>
					<p class="type-help text-muted-foreground">
						{m.admin_settings_logo_media_id_help()}
					</p>
				</div>
				<div class="grid gap-4 sm:grid-cols-2">
					<div class="space-y-1.5">
						<Label for="hero_title_en">{m.admin_settings_hero_title_en()}</Label>
						<Input id="hero_title_en" name="hero_title_en" bind:value={heroTitleEn} />
					</div>
					<div class="space-y-1.5">
						<Label for="hero_title_th">{m.admin_settings_hero_title_th()}</Label>
						<Input id="hero_title_th" name="hero_title_th" bind:value={heroTitleTh} />
					</div>
					<div class="space-y-1.5">
						<Label for="hero_subtitle_en">{m.admin_settings_hero_subtitle_en()}</Label>
						<Input id="hero_subtitle_en" name="hero_subtitle_en" bind:value={heroSubtitleEn} />
					</div>
					<div class="space-y-1.5">
						<Label for="hero_subtitle_th">{m.admin_settings_hero_subtitle_th()}</Label>
						<Input id="hero_subtitle_th" name="hero_subtitle_th" bind:value={heroSubtitleTh} />
					</div>
				</div>
				<p class="type-help text-muted-foreground">
					{m.admin_settings_hero_help()}
				</p>
			</Card>

		<SaveBar dirty={dirty.dirty} {saving} saveLabel={m.cms_settings_save()} />
	</form>
</PageShell>
