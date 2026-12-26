<script lang="ts">
  import { enhance } from "$app/forms";
  import { invalidateAll } from "$app/navigation";
  import { resolve } from "$app/paths";
  import { CloudDownload, ExternalLink } from "@lucide/svelte";
  import * as m from "$lib/paraglide/messages";
  import { adminBrand } from "$lib/components/admin/admin-title";
  import { getLocale } from "$lib/paraglide/runtime";
  import { Button } from "$lib/components/ui";
  import { PageShell, PageHeader, StatusBadge } from "$lib/components/admin";
  import type { StatusTone } from "$lib/components/admin/StatusBadge.svelte";
  import type { ActionData, PageData } from "./$types";

  let { data, form }: { data: PageData; form: ActionData } = $props();

  type Run = NonNullable<NonNullable<PageData["status"]>["prepare"]>;

  let confirmed = $state(false);
  let busy = $state(false);

  const dateFmt = $derived(
    new Intl.DateTimeFormat(getLocale() === "th" ? "th-TH" : "en-US", {
      dateStyle: "medium",
      timeStyle: "short",
    }),
  );

  const active = $derived(
    !!data.status &&
      [data.status.prepare, data.status.publish].some(
        (r) => r && r.status !== "completed",
      ),
  );

  // Poll while a run is queued or running; stop as soon as it completes.
  $effect(() => {
    if (!active) return;
    const id = setInterval(() => invalidateAll(), 15_000);
    return () => clearInterval(id);
  });

  function runBadge(run: Run | null): { label: string; tone: StatusTone } {
    if (!run) return { label: m.admin_updates_status_not_started(), tone: "neutral" };
    if (run.status === "queued") return { label: m.admin_updates_status_queued(), tone: "info" };
    if (run.status === "in_progress") {
      return { label: m.admin_updates_status_running(), tone: "attention" };
    }
    if (run.conclusion === "success") return { label: m.admin_updates_status_success(), tone: "success" };
    if (run.conclusion === "cancelled") {
      return { label: m.admin_updates_status_cancelled(), tone: "neutral" };
    }
    return { label: m.admin_updates_status_failed(), tone: "critical" };
  }

  const st = $derived(data.status);
  const prepareBadge = $derived(runBadge(st?.prepare ?? null));
  const publishBadge = $derived(runBadge(st?.publish ?? null));

  const submit = () => {
    busy = true;
    return async ({ update }: { update: () => Promise<void> }) => {
      await update();
      busy = false;
      confirmed = false;
    };
  };
</script>

<svelte:head><title>{m.admin_updates_title()} — {adminBrand()}</title></svelte:head>

{#snippet runDetails(run: Run | null)}
  {#if run}
    <div class="mt-3 space-y-2 text-sm">
      {#if run.currentStep && run.status !== "completed"}
        <p class="text-muted-foreground">{m.admin_updates_now({ step: run.currentStep })}</p>
      {/if}
      {#if run.status === "completed" && run.conclusion === "failure"}
        <p>{m.admin_updates_needs_developer_help()}</p>
        {#if run.failedStep}
          <p class="text-muted-foreground">{m.admin_updates_failed_at({ step: run.failedStep })}</p>
        {/if}
        {#if run.conflicts.length}
          <div>
            <p class="font-medium">{m.admin_updates_conflicts()}</p>
            <ul class="mt-1 list-inside list-disc break-all font-mono text-xs">
              {#each run.conflicts as file (file)}<li>{file}</li>{/each}
            </ul>
          </div>
        {/if}
        {#if run.workflowChanges.length}
          <div>
            <p class="font-medium">{m.admin_updates_workflow_changes()}</p>
            <ul class="mt-1 list-inside list-disc break-all font-mono text-xs">
              {#each run.workflowChanges as file (file)}<li>{file}</li>{/each}
            </ul>
          </div>
        {/if}
      {/if}
      {#if run.workflowReview.length}
        <div>
          <p class="font-medium">{m.admin_updates_workflow_review()}</p>
          <ul class="type-caption mt-1 list-inside list-disc break-all font-mono">
            {#each run.workflowReview as file (file)}<li>{file}</li>{/each}
          </ul>
        </div>
      {/if}
      <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitHub / staging URL, not an app route -->
      <a href={run.url}
        target="_blank"
        rel="noopener noreferrer"
        class="inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
      >
        {m.admin_updates_view_run()}
        <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
      </a>
    </div>
  {/if}
{/snippet}

<PageShell width="form">
  <PageHeader
    title={m.admin_updates_title()}
    description={m.admin_updates_help()}
    icon={CloudDownload}
    breadcrumbs={[
      { label: m.cms_settings(), href: resolve("/(admin)/admin/settings") },
      { label: m.admin_updates_title() },
    ]}
  />

  {#if form?.error}
    <div
      role="alert"
      class="mb-4 rounded-md border border-red-300 bg-red-100 p-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300"
    >
      {form.error}
    </div>
  {:else if form && "dispatched" in form && form.dispatched}
    <div
      role="status"
      class="mb-4 rounded-md border border-green-300 bg-green-100 p-3 text-sm text-green-800 dark:border-green-500/40 dark:bg-green-500/15 dark:text-green-300"
    >
      {form.kind === "publish"
        ? m.admin_updates_dispatched_publish({ tag: form.dispatched })
        : m.admin_updates_dispatched_prepare({ tag: form.dispatched })}
    </div>
  {/if}

  <section class="rounded-lg border border-border bg-card p-4" aria-labelledby="updates-version">
    <div class="flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <p class="text-xs uppercase tracking-wide text-muted-foreground">{m.admin_updates_current()}</p>
        <p class="font-mono text-lg font-semibold">v{data.currentVersion}</p>
      </div>
      {#if data.latest}
        <StatusBadge status="available" tone="info" label={data.latest.tag} />
      {/if}
    </div>
    <h2 id="updates-version" class="mt-3 text-base font-semibold">
      {data.latest
        ? m.admin_updates_available({ tag: data.latest.tag })
        : m.admin_updates_up_to_date()}
    </h2>
    {#if data.feedError}
      <p class="mt-1 text-sm text-amber-700 dark:text-amber-300">{m.admin_updates_feed_error()}</p>
    {:else}
      <p class="mt-1 text-xs text-muted-foreground">
        {m.admin_updates_checked_at({ time: dateFmt.format(new Date(data.checkedAt)) })}
      </p>
    {/if}
  </section>

  {#if data.latest}
    {#if !data.configured}
      <section
        class="mt-6 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm dark:border-amber-500/40 dark:bg-amber-500/10"
        aria-labelledby="updates-manual"
      >
        <h2 id="updates-manual" class="font-semibold">{m.admin_updates_not_configured_title()}</h2>
        <p class="mt-1">{m.admin_updates_not_configured_help()}</p>
        <pre
          class="mt-3 overflow-x-auto rounded-md bg-muted p-3 font-mono text-xs leading-relaxed text-foreground"><code
            >{data.manual}</code
          ></pre>
        {#if data.missing.length}
          <p class="mt-3 text-xs text-muted-foreground">
            {m.admin_updates_missing()}
            <code class="break-all font-mono">{data.missing.join(", ")}</code>
          </p>
        {/if}
      </section>
    {:else}
      {#if data.statusError}
        <div
          role="alert"
          class="mt-6 rounded-md border border-red-300 bg-red-100 p-3 text-sm text-red-800 dark:border-red-500/40 dark:bg-red-500/15 dark:text-red-300"
        >
          <strong>{m.admin_updates_status_error()}</strong>
          {data.statusError}
        </div>
      {/if}

      <section class="mt-6 rounded-lg border border-border bg-card p-4" aria-labelledby="updates-prepare">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <h2 id="updates-prepare" class="text-base font-semibold">{m.admin_updates_step_prepare()}</h2>
          <StatusBadge status="prepare" tone={prepareBadge.tone} label={prepareBadge.label} />
        </div>
        <p class="mt-1 text-sm text-muted-foreground">
          {m.admin_updates_step_prepare_help({ tag: data.latest.tag })}
        </p>

        {@render runDetails(st?.prepare ?? null)}

        {#if st?.prepare?.conclusion === "success"}
          <div class="mt-3 space-y-1 text-sm">
            <p>{m.admin_updates_staging_ready()}</p>
            <div class="flex flex-wrap gap-x-4">
              {#if data.stagingUrl}
                <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitHub / staging URL, not an app route -->
                <a href={data.stagingUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex min-h-11 items-center gap-1 text-primary underline-offset-4 hover:underline"
                >
                  {m.admin_updates_open_staging()}
                  <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              {/if}
              {#if st.pullRequest}
                <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitHub / staging URL, not an app route -->
                <a href={st.pullRequest.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  class="inline-flex min-h-11 items-center gap-1 text-primary underline-offset-4 hover:underline"
                >
                  {m.admin_updates_pull_request({ number: String(st.pullRequest.number) })}
                  <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
                </a>
              {/if}
            </div>
          </div>
        {/if}

        <form method="POST" action="?/prepare" use:enhance={submit} class="mt-4">
          <input type="hidden" name="tag" value={data.latest.tag} />
          <Button type="submit" class="min-h-11 w-full sm:w-auto" disabled={busy || !st?.canPrepare}>
            {st?.prepare ? m.admin_updates_prepare_again() : m.admin_updates_prepare_button()}
          </Button>
        </form>
      </section>

      <section class="mt-6 rounded-lg border border-border bg-card p-4" aria-labelledby="updates-publish">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <h2 id="updates-publish" class="text-base font-semibold">{m.admin_updates_step_publish()}</h2>
          <StatusBadge status="publish" tone={publishBadge.tone} label={publishBadge.label} />
        </div>
        <p class="mt-1 text-sm text-muted-foreground">{m.admin_updates_step_publish_help()}</p>

        {#if st?.publish?.status === "completed" && st.publish.conclusion === "success"}
          <p class="mt-3 text-sm text-green-700 dark:text-green-300">
            {m.admin_updates_published({ tag: data.latest.tag })}
          </p>
        {:else if st?.publish?.status === "completed" && st.publish.conclusion === "failure"}
          <p class="mt-3 text-sm font-medium text-destructive">{m.admin_updates_publish_failed()}</p>
        {/if}

        {@render runDetails(st?.publish ?? null)}

        {#if st?.publish?.bookmark}
          <div class="mt-3 text-sm">
            <p class="font-medium">{m.admin_updates_bookmark()}</p>
            <p class="text-muted-foreground">{m.admin_updates_bookmark_help()}</p>
            <code class="mt-1 block break-all rounded-md bg-muted p-2 font-mono text-xs"
              >npx wrangler d1 time-travel restore &lt;database&gt; --env production --bookmark={st.publish.bookmark}</code
            >
          </div>
        {/if}

        {#if st?.canPublish}
          <form method="POST" action="?/publish" use:enhance={submit} class="mt-4 space-y-3">
            <input type="hidden" name="tag" value={data.latest.tag} />
            <label class="flex min-h-11 items-center gap-2 text-sm">
              <input
                type="checkbox"
                name="confirm"
                value="yes"
                bind:checked={confirmed}
                required
                class="h-4 w-4 rounded border-border"
              />
              {m.admin_updates_publish_confirm()}
            </label>
            <Button
              type="submit"
              variant="destructive"
              class="min-h-11 w-full sm:w-auto"
              disabled={busy || !confirmed}
            >
              {m.admin_updates_publish_button()}
            </Button>
          </form>
        {:else if !st?.publish || st.publish.status === "completed"}
          <p class="mt-4 text-xs text-muted-foreground">{m.admin_updates_publish_locked()}</p>
        {/if}
      </section>

      {#if active}
        <p class="mt-3 text-xs text-muted-foreground" aria-live="polite">{m.admin_updates_auto_refresh()}</p>
      {/if}
    {/if}

    <section class="mt-6" aria-labelledby="updates-notes">
      <h2 id="updates-notes" class="text-base font-semibold">{m.admin_updates_release_notes()}</h2>
      {#if data.releases.length > 1}
        <p class="mt-1 text-sm text-muted-foreground">
          {m.admin_updates_included({ count: String(data.releases.length) })}
        </p>
      {/if}
      <div class="mt-3 space-y-3">
        {#each data.releases as release, i (release.tag)}
          <details class="rounded-lg border border-border bg-card" open={i === 0}>
            <summary class="flex min-h-11 cursor-pointer flex-wrap items-center gap-x-2 px-4 py-2 text-sm font-medium">
              <span class="font-mono">{release.tag}</span>
              {#if release.name !== release.tag}
                <span class="min-w-0 text-muted-foreground">{release.name}</span>
              {/if}
            </summary>
            <div class="border-t border-border px-4 py-3">
              <div class="prose prose-sm max-w-none break-words dark:prose-invert">
                <!-- eslint-disable-next-line svelte/no-at-html-tags -- release notes rendered server-side by renderMarkdown ($lib/markdown), which reduces raw HTML to an allowlist -->
                {@html release.html}
              </div>
              <!-- eslint-disable-next-line svelte/no-navigation-without-resolve -- external GitHub / staging URL, not an app route -->
              <a href={release.url}
                target="_blank"
                rel="noopener noreferrer"
                class="mt-2 inline-flex min-h-11 items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
              >
                {m.admin_updates_view_on_github()}
                <ExternalLink class="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            </div>
          </details>
        {/each}
      </div>
    </section>
  {/if}
</PageShell>
