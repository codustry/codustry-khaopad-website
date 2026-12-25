import { error, fail, redirect } from "@sveltejs/kit";
import { logAudit } from "$lib/server/audit";
import { canManageUpdates } from "$lib/server/auth/permissions";
import { renderMarkdown } from "$lib/markdown";
import { readUpdaterConfig } from "$lib/server/updater/config";
import { GitHubError } from "$lib/server/updater/github-app";
import {
  ENGINE_REPO_URL,
  getReleaseFeed,
  isOfferedRelease,
  newerReleases,
} from "$lib/server/updater/releases";
import {
  createRepoClient,
  getUpdateStatus,
  type UpdateStatus,
} from "$lib/server/updater/repo";
import {
  CURRENT_ENGINE_VERSION,
  updateBranchFor,
} from "$lib/server/updater/version";
import type { Actions, PageServerLoad, RequestEvent } from "./$types";
import * as m from "$lib/paraglide/messages";

/**
 * Engine updates (one-click update). **super_admin only**: Prepare and
 * Publish change the code the site runs. See docs/UPDATING.md.
 *
 * Nothing here returns or logs the GitHub token: it is minted inside
 * `createRepoClient` per request and never leaves that closure. Errors
 * reaching the page carry an HTTP status, not GitHub's response body.
 */
function requireSuperAdmin(locals: App.Locals) {
  if (!locals.user) throw error(401, "Not authenticated");
  if (!canManageUpdates(locals.user)) {
    throw error(403, "Only super admins can manage engine updates.");
  }
}

function describeGitHubError(err: unknown): string {
  if (err instanceof GitHubError) {
    if (err.status === 401 || err.status === 403) {
      return `GitHub refused the request (HTTP ${err.status}). Check the GitHub App's permissions and installation.`;
    }
    if (err.status === 404) {
      return "GitHub returned 404. Check KHAOPAD_UPDATER_REPO, the installation, and that the workflow files exist on the default branch.";
    }
    return err.message;
  }
  return "Could not reach GitHub.";
}

function manualCommands(tag: string): string {
  const branch = updateBranchFor(tag);
  return [
    `git fetch --no-tags ${ENGINE_REPO_URL}.git "refs/tags/${tag}:refs/tags/${tag}"`,
    `git switch -c ${branch} origin/main`,
    `git merge --no-edit ${tag}`,
    `pnpm install`,
    `pnpm exec paraglide-js compile --project ./project.inlang --outdir ./src/lib/paraglide`,
    `pnpm run check && pnpm run test && pnpm run build`,
    `git push -u origin ${branch}`,
  ].join("\n");
}

export const load: PageServerLoad = async ({ locals, platform }) => {
  if (!locals.user) throw redirect(302, "/admin/login");
  requireSuperAdmin(locals);

  const env = platform?.env as Record<string, unknown> | undefined;
  const feed = await getReleaseFeed(platform?.env?.CONTENT_CACHE);
  const newer = newerReleases(feed, CURRENT_ENGINE_VERSION).map((r) => ({
    ...r,
    html: renderMarkdown(r.body),
  }));
  const latest = newer[0] ?? null;
  const config = readUpdaterConfig(env);

  let status: UpdateStatus | null = null;
  let statusError: string | null = null;
  if (config.configured && latest) {
    try {
      status = await getUpdateStatus(
        createRepoClient(config.creds),
        latest.tag,
      );
    } catch (err) {
      statusError = describeGitHubError(err);
    }
  }

  return {
    currentVersion: CURRENT_ENGINE_VERSION,
    releases: newer,
    latest: latest
      ? { tag: latest.tag, name: latest.name, url: latest.url }
      : null,
    checkedAt: feed.checkedAt,
    feedError: feed.error,
    configured: config.configured,
    missing: config.configured ? [] : config.missing,
    repo: config.configured ? config.creds.repo : null,
    stagingUrl: config.stagingUrl,
    manual: latest ? manualCommands(latest.tag) : null,
    status,
    statusError,
  };
};

type Kind = "prepare" | "publish";

/**
 * Shared action body: role gate, config, tag validation against the live
 * release feed, state gate, dispatch, audit. Every attempt that passes
 * the role gate is audited, including the ones refused.
 */
async function runAction(event: RequestEvent, kind: Kind) {
  const { locals, platform, request } = event;
  requireSuperAdmin(locals);
  const env = platform?.env;
  const actor = locals.user!.id;
  const audit = (
    tag: string,
    outcome: string,
    extra: Record<string, unknown> = {},
  ) =>
    env?.DB
      ? logAudit(env.DB, actor, `updater.${kind}`, tag || "unknown", {
          tag,
          outcome,
          ...extra,
        })
      : Promise.resolve();

  const form = await request.formData();
  const tag = String(form.get("tag") ?? "");

  const config = readUpdaterConfig(env as Record<string, unknown> | undefined);
  if (!config.configured) {
    await audit(tag, "not_configured");
    return fail(400, { kind, error: m.admin_updates_err_not_configured() });
  }

  const feed = await getReleaseFeed(env?.CONTENT_CACHE);
  if (!isOfferedRelease(feed, tag, CURRENT_ENGINE_VERSION)) {
    await audit(tag.slice(0, 32), "invalid_tag");
    return fail(400, {
      kind,
      error: m.admin_updates_err_bad_release(),
    });
  }

  if (kind === "publish" && form.get("confirm") !== "yes") {
    return fail(400, { kind, error: m.admin_updates_err_confirm_staging() });
  }

  const client = createRepoClient(config.creds);
  try {
    const status = await getUpdateStatus(client, tag);
    const allowed = kind === "prepare" ? status.canPrepare : status.canPublish;
    if (!allowed) {
      await audit(tag, "refused_state");
      return fail(409, {
        kind,
        error:
          kind === "prepare"
            ? "An update run is already in progress."
            : "Publish needs a successful Prepare run and an open update pull request, with nothing else running.",
      });
    }
    if (kind === "prepare") await client.dispatchPrepare(tag);
    else await client.dispatchPublish(tag);
  } catch (err) {
    const message = describeGitHubError(err);
    await audit(tag, "github_error", {
      status: err instanceof GitHubError ? err.status : null,
    });
    return fail(502, { kind, error: message });
  }

  await audit(tag, "dispatched", { repo: config.creds.repo });
  return { kind, dispatched: tag };
}

export const actions: Actions = {
  prepare: (event) => runAction(event, "prepare"),
  publish: (event) => runAction(event, "publish"),
};
