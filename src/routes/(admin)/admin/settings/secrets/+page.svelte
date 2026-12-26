<script lang="ts">
  import { enhance } from "$app/forms";
  import { resolve } from "$app/paths";
  import { page } from "$app/state";
  import { KeyRound } from "@lucide/svelte";
  import * as m from "$lib/paraglide/messages";
  import { adminBrand } from "$lib/components/admin/admin-title";
  import { getLocale } from "$lib/paraglide/runtime";
  import { Button } from "$lib/components/ui";
  import { PageShell, PageHeader, StatusBadge } from "$lib/components/admin";
  import { TextInput } from "$lib/components/admin/kit";
  import { secretGroup, secretHelp, secretLabel } from "./secret-text";
  import type { ActionData, PageData } from "./$types";

  let { data, form }: { data: PageData; form: ActionData } = $props();

  const statusFor = (key: string) => data.statuses.find((s) => s.key === key);
</script>

<svelte:head><title>{m.admin_secrets_title()} — {adminBrand()}</title></svelte:head>

<PageShell width="form">
  <PageHeader
    title={m.admin_secrets_title()}
    description={m.admin_secrets_help()}
    icon={KeyRound}
    breadcrumbs={[
      { label: m.cms_settings(), href: resolve("/(admin)/admin/settings") },
      { label: m.admin_secrets_title() },
    ]}
  />

  {#if !data.platformReady}
    <div
      class="rounded-md border border-amber-300 bg-amber-100 p-4 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
    >
      {m.admin_secrets_no_db()}
    </div>
  {:else}
    {#if !data.hasMasterSecret}
      <div
        class="mb-6 rounded-md border border-red-300 bg-red-100 p-4 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300"
      >
        <strong>{m.admin_secrets_no_master_title()}</strong>
        {m.admin_secrets_no_master_help()}
        <code class="mt-2 block font-mono text-xs"
          >npx wrangler secret put BETTER_AUTH_SECRET</code
        >
      </div>
    {/if}

    {#if form?.error}
      <div role="alert"
        class="mb-4 rounded-md border border-red-300 bg-red-100 p-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300"
      >
        {form.error}
      </div>
    {:else if form?.success}
      <div
        class="mb-4 rounded-md border border-green-300 bg-green-100 p-3 text-sm text-green-800 dark:border-green-500/40 dark:bg-green-500/15 dark:text-green-300"
      >
        {form.removed
          ? m.admin_secrets_removed({ key: form.key })
          : m.admin_secrets_saved({ key: form.key })}
      </div>
    {/if}

    {#if data.beamHealth}
      {@const h = data.beamHealth}
      <section class="mb-8 rounded-lg border border-border p-4" aria-labelledby="payment-health">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="payment-health" class="text-sm font-semibold uppercase tracking-wide">
              {m.admin_secrets_payment_health()}
            </h2>
            <p class="mt-0.5 text-xs text-muted-foreground">
              Beam Checkout ·
              {h.mode === "live"
                ? m.admin_secrets_mode_live()
                : h.mode === "playground"
                  ? m.admin_secrets_mode_playground()
                  : m.admin_secrets_mode_custom({ host: h.apiBaseUrl })}
            </p>
          </div>
          <StatusBadge
            status={h.configured ? "configured" : "not configured"}
            tone={h.configured ? "success" : "danger"}
            label={h.configured
              ? m.admin_secrets_status_configured()
              : m.admin_secrets_status_not_configured()}
          />
        </div>

        <dl class="mt-4 grid gap-2 text-sm sm:grid-cols-[10rem_1fr]">
          <dt class="text-muted-foreground">{m.admin_nav_credentials()}</dt>
          <dd>
            {#if h.configured}
              {m.admin_secrets_all_keys_resolve()}
            {:else}
              {#if h.missing.length}
                <span class="block">{m.admin_secrets_not_set_list()} <code class="font-mono text-xs">{h.missing.join(", ")}</code></span>
              {/if}
              {#if h.undecryptable.length}
                <span class="block text-destructive">
                  {m.admin_secrets_undecryptable_list()}
                  <code class="font-mono text-xs">{h.undecryptable.join(", ")}</code>
                </span>
              {/if}
            {/if}
            {#if h.unread.length}
              <span class="block text-amber-700 dark:text-amber-300">
                {m.admin_secrets_unread_list()}
                <code class="font-mono text-xs">{h.unread.join(", ")}</code>
              </span>
            {/if}
          </dd>

          <dt class="text-muted-foreground">{m.admin_secrets_last_webhook()}</dt>
          <dd>
            {#if h.lastWebhookAt}
              {new Date(h.lastWebhookAt).toLocaleString(
                getLocale() === "th" ? "th-TH" : "en-US",
              )}
            {:else}
              <span class="text-amber-700 dark:text-amber-300">
                {m.admin_secrets_webhook_none_before()}
                <code class="font-mono text-xs">{page.url.origin}/api/shop/webhook/beam</code>
                {m.admin_secrets_webhook_none_after()}
              </span>
            {/if}
          </dd>
        </dl>

        <form method="POST" action="?/testBeam" use:enhance class="mt-4 flex items-center gap-3">
          <Button type="submit" variant="outline" size="sm" disabled={!h.configured}>
            {m.admin_secrets_test_connection()}
          </Button>
          {#if form && "beamTest" in form && form.beamTest}
            {#if form.beamTest.ok}
              <span class="text-sm text-green-700 dark:text-green-300">{m.admin_secrets_beam_ok()}</span>
            {:else}
              <span class="text-sm text-destructive">
                {form.beamTest.status === 401 || form.beamTest.status === 403
                  ? m.admin_secrets_beam_rejected()
                  : form.beamTest.status === 0
                    ? m.admin_secrets_beam_unreachable()
                    : m.admin_secrets_beam_http({ status: String(form.beamTest.status) })}
              </span>
            {/if}
          {/if}
        </form>
      </section>
    {/if}

    {#each data.groups as group (group.name)}
      <section class="mb-8">
        <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide">
          {secretGroup(group.name)}
        </h2>

        <div class="space-y-4">
          {#each group.defs as def (def.key)}
            {@const status = statusFor(def.key)}
            <div class="rounded-lg border border-border p-4">
              <div class="flex items-start justify-between gap-4">
                <div>
                  <label for={def.key} class="type-label">
                    {secretLabel(def)}
                  </label>
                  <p class="type-help ink-subdued font-mono">
                    {def.key}
                  </p>
                </div>

                {#if status?.source === "env"}
                  <StatusBadge
                    status="env"
                    tone="info"
                    label={m.admin_secrets_status_env()}
                    class="shrink-0"
                  />
                {:else if status?.undecryptable}
                  <StatusBadge
                    status="undecryptable"
                    tone="danger"
                    label={m.admin_secrets_status_undecryptable()}
                    class="shrink-0"
                  />
                {:else if status?.configured}
                  <StatusBadge
                    status="configured"
                    tone="success"
                    label={m.admin_secrets_status_configured()}
                    class="shrink-0"
                  />
                {:else}
                  <StatusBadge
                    status="not_set"
                    tone="neutral"
                    label={m.admin_secrets_status_not_set()}
                    class="shrink-0"
                  />
                {/if}
              </div>

              <p class="type-help ink-subdued mt-2">{secretHelp(def)}</p>

              {#if status?.preview}
                <p class="mt-2 font-mono text-xs">
                  {m.admin_secrets_current()} <span class="rounded bg-muted px-1.5 py-0.5"
                    >{status.preview}</span
                  >
                </p>
              {/if}

              {#if status?.undecryptable}
                <p class="mt-2 text-xs text-red-700 dark:text-red-300">
                  {m.admin_secrets_undecryptable_help()}
                </p>
              {/if}

              {#if status?.source === "env"}
                <p class="mt-3 text-xs text-muted-foreground">
                  {m.admin_secrets_env_help()}
                </p>
              {:else}
                <form
                  method="POST"
                  action="?/save"
                  use:enhance
                  class="mt-3 flex gap-2"
                >
                  <input type="hidden" name="key" value={def.key} />
                  <!-- Kit field: 16px text on phones (no iOS zoom). Each row
                       saves on its own, so its button is secondary. -->
                  <TextInput
                    id={def.key}
                    name="value"
                    type={def.sensitive ? "password" : "text"}
                    autocomplete="off"
                    placeholder={status?.configured
                      ? m.admin_secrets_placeholder_replace()
                      : m.admin_secrets_placeholder_paste()}
                    class="min-w-0 flex-1"
                    disabled={!data.hasMasterSecret}
                  />
                  <Button type="submit" variant="outline" disabled={!data.hasMasterSecret}>
                    {m.cms_save()}
                  </Button>
                </form>

                {#if status?.configured || status?.undecryptable}
                  <form method="POST" action="?/remove" use:enhance class="mt-2">
                    <input type="hidden" name="key" value={def.key} />
                    <Button
                      type="submit"
                      variant="ghost"
                      size="sm"
                      class="-ml-3 text-destructive hover:text-destructive"
                    >
                      {m.admin_secrets_remove()}
                    </Button>
                  </form>
                {/if}
              {/if}
            </div>
          {/each}
        </div>
      </section>
    {/each}

    <section class="mt-10 rounded-lg border border-dashed border-border p-4">
      <h2 class="text-sm font-semibold">{m.admin_secrets_cf_only_title()}</h2>
      <p class="mt-2 text-xs text-muted-foreground">
        <code class="font-mono">BETTER_AUTH_SECRET</code>
        {m.admin_secrets_cf_only_auth()}
      </p>
      <p class="mt-2 text-xs text-muted-foreground">
        <code class="font-mono">CLOUDFLARE_API_TOKEN</code>
        {m.admin_secrets_cf_only_and()}
        <code class="font-mono">CLOUDFLARE_ACCOUNT_ID</code>
        {m.admin_secrets_cf_only_deploy()}
      </p>
    </section>
  {/if}
</PageShell>
