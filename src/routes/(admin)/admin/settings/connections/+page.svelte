<script lang="ts">
  import { resolve } from "$app/paths";
  import { Page, StatusBadge } from "$lib/components/admin";
  import { adminTitle } from "$lib/components/admin/admin-title";
  import * as m from "$lib/paraglide/messages";
  import type { PageData } from "./$types";

  let { data }: { data: PageData } = $props();

  const paired =
    data.apiKeyConfigured &&
    (data.webhookSecretConfigured || data.inboundSecretConfigured);

  const secrets = $derived([
    {
      name: "TONBAB_INBOUND_SECRET",
      set: data.inboundSecretConfigured,
      missingTone: "neutral" as const,
    },
    {
      name: "TONBAB_WEBHOOK_SECRET",
      set: data.webhookSecretConfigured,
      missingTone: "danger" as const,
    },
    {
      name: "TONBAB_API_KEY",
      set: data.apiKeyConfigured,
      missingTone: "neutral" as const,
    },
  ]);
</script>

<svelte:head><title>{adminTitle(m.cms_connections())}</title></svelte:head>

<Page
  width="narrow"
  title={m.cms_connections()}
  description={m.admin_conn_description()}
  backHref={resolve("/(admin)/admin/settings")}
  backLabel={m.cms_settings()}
>

  {#if !data.platformReady}
    <div
      class="rounded-md border border-amber-300 bg-amber-100 p-4 text-sm text-amber-900 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200"
    >
      {m.admin_conn_db_unavailable()}
    </div>
  {:else}
    <!-- Live status -->
    <section class="mb-8">
      <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide">
        {m.admin_conn_status_heading()}
      </h2>
      <div class="rounded-lg border border-border p-4">
        <div class="flex items-start justify-between gap-4">
          <div>
            <p class="text-sm font-medium">{m.admin_conn_pairing()}</p>
            <p class="mt-0.5 text-xs text-muted-foreground">
              {m.admin_conn_pairing_help()}
            </p>
          </div>
          {#if paired}
            <StatusBadge
              status="paired"
              tone="success"
              label={m.admin_conn_paired()}
              class="shrink-0"
            />
          {:else}
            <StatusBadge
              status="not_paired"
              tone="neutral"
              label={m.admin_conn_not_paired()}
              class="shrink-0"
            />
          {/if}
        </div>

        <dl class="mt-4 grid gap-3 text-sm sm:grid-cols-2">
          {#each secrets as secret (secret.name)}
            <div
              class="flex items-center justify-between gap-2 rounded-md bg-muted/50 px-3 py-2"
            >
              <dt class="font-mono text-xs">{secret.name}</dt>
              <dd>
                {#if secret.set}
                  <StatusBadge
                    status="ok"
                    tone="success"
                    label={m.admin_secrets_status_configured()}
                  />
                {:else}
                  <StatusBadge
                    status="missing"
                    tone={secret.missingTone}
                    label={m.admin_secrets_status_not_set()}
                  />
                {/if}
              </dd>
            </div>
          {/each}
        </dl>

        <div class="mt-4 border-t border-border pt-3 text-sm">
          {#if data.lastSync}
            <p>
              {m.admin_conn_last_sync()}
              <span class="font-medium">{data.lastSync.action}</span>
              → {data.lastSync.result}
              {#if data.lastSync.detail}({data.lastSync.detail}){/if}
              <span class="text-muted-foreground">
                {m.admin_conn_last_sync_at({
                  at: new Date(data.lastSync.at).toLocaleString(),
                })}</span
              >
            </p>
          {:else}
            <p class="text-muted-foreground">{m.admin_conn_no_sync()}</p>
          {/if}
          <p class="mt-1 text-xs text-muted-foreground">
            {m.admin_conn_processed({ count: data.totalCount })}
            {#if data.errorCount > 0}
              · <span class="text-red-600 dark:text-red-400"
                >{m.admin_conn_errors({ count: data.errorCount })}</span
              >
            {/if}
          </p>
        </div>
      </div>
    </section>

    <!-- Pairing guide -->
    <section class="mb-8">
      <h2 class="mb-3 text-sm font-semibold uppercase tracking-wide">
        {m.admin_conn_how_heading()}
      </h2>
      <ol class="list-decimal space-y-3 pl-5 text-sm">
        <li>{m.admin_conn_step_mint()}</li>
        <li>
          {m.admin_conn_step_paste()}
          <a
            class="underline underline-offset-2"
            href={resolve("/(admin)/admin/settings/secrets")}
            >{m.admin_secrets_title()}</a
          >
          {m.admin_conn_step_paste_after()}
        </li>
        <li>
          {m.admin_conn_step_endpoint()}
          <code
            class="mt-1 block w-fit rounded bg-muted px-2 py-1 font-mono text-xs"
            >{data.endpointUrl}</code
          >
        </li>
        <li>
          {m.admin_conn_step_signature()}
          <code class="rounded bg-muted px-1 font-mono text-xs"
            >Tonbab-Signature</code
          >
          {m.admin_conn_step_signature_legacy()}
          <code class="rounded bg-muted px-1 font-mono text-xs"
            >X-Tonbab-Signature</code
          >
          {m.admin_conn_step_signature_after()}
        </li>
      </ol>
      <p class="mt-3 text-xs text-muted-foreground">
        {m.admin_conn_channel_note()}
        <code class="rounded bg-muted px-1 font-mono">tonbab_pos</code>
        {m.admin_conn_channel_note_after()}
      </p>
    </section>
  {/if}
</Page>
