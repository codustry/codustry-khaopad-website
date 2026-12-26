/**
 * The site repo, as seen through a narrowed installation token.
 *
 * Every call here goes to the ONE repo named in KHAOPAD_UPDATER_REPO. The
 * token is minted lazily on first use, held only in this client's
 * closure, and dropped with it at the end of the request.
 *
 * Workflow runs are found by their `run-name` (khaopad-update.yml and
 * deploy.yml set it from the tag), so the page can poll status without
 * storing run ids anywhere.
 */
import {
  GITHUB_API,
  GitHubError,
  githubHeaders,
  mintInstallationToken,
  type AppCredentials,
} from "./github-app";
import { isValidReleaseTag, updateBranchFor } from "./version";

export const PREPARE_WORKFLOW = "khaopad-update.yml";
export const PUBLISH_WORKFLOW = "deploy.yml";
/**
 * The Prepare job that pushes. On a successful run its (short) log is
 * read for the workflow files the update applied, so the page can list
 * them for review. The verify job's log is far larger and not read then.
 */
export const PREPARE_PUSH_JOB = "push";

export const prepareRunTitle = (tag: string) => `Khao Pad update ${tag}`;
export const publishRunTitle = (tag: string) => `Khao Pad publish ${tag}`;

export type RawRun = {
  id: number;
  status: string;
  conclusion: string | null;
  html_url: string;
  display_title?: string;
  created_at: string;
  head_branch?: string;
};

type RawJob = {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  steps?: { name: string; status: string; conclusion: string | null }[];
};

export type RunView = {
  id: number;
  /** queued | in_progress | completed (others are folded into these). */
  status: "queued" | "in_progress" | "completed";
  conclusion: string | null;
  url: string;
  createdAt: string;
  /** Step running now, when in progress. */
  currentStep: string | null;
  /** First failed step, as "job › step", when the run failed. */
  failedStep: string | null;
  /** Files the merge left conflicted (prepare). */
  conflicts: string[];
  /** Workflow files the release changes and that blocked it (no push App). */
  workflowChanges: string[];
  /** Workflow files the update applied with the push App: review them. */
  workflowReview: string[];
  /** D1 Time Travel bookmark recorded before migrating (publish). */
  bookmark: string | null;
};

export type PullRequestView = { number: number; url: string };

export type RepoClient = ReturnType<typeof createRepoClient>;

const MAX_MARKERS = 200;
const PATH_PATTERN = /^[A-Za-z0-9._/@+-]{1,300}$/;
const BOOKMARK_PATTERN = /^[0-9a-f][0-9a-f-]{15,127}$/i;
/** Lines the workflows print on purpose: `<timestamp> KHAOPAD_<KIND> <value>`. */
const MARKER_LINE =
  /^(?:\d{4}-\d{2}-\d{2}T\S+\s)?KHAOPAD_(CONFLICT|WORKFLOW_CHANGE|WORKFLOW_REVIEW|D1_BOOKMARK) (\S+)\s*$/;

export type LogMarkers = {
  conflicts: string[];
  workflowChanges: string[];
  workflowReview: string[];
  bookmark: string | null;
};

const LIST_FOR = {
  CONFLICT: "conflicts",
  WORKFLOW_CHANGE: "workflowChanges",
  WORKFLOW_REVIEW: "workflowReview",
} as const;

function addPaths(list: string[], paths: string[]) {
  for (const p of paths) {
    if (list.length < MAX_MARKERS && !list.includes(p)) list.push(p);
  }
}

/**
 * Extract marker lines from a job log. Only whole lines that start with
 * the marker count, so the echoed script text in the log (which has an
 * `echo` and ANSI codes in front) is never mistaken for one. Values are
 * format-checked before they reach the page.
 */
export function parseLogMarkers(log: string): LogMarkers {
  const out: LogMarkers = {
    conflicts: [],
    workflowChanges: [],
    workflowReview: [],
    bookmark: null,
  };
  for (const raw of log.split(/\r?\n/)) {
    const m = MARKER_LINE.exec(raw);
    if (!m) continue;
    const [, kind, value] = m as unknown as [string, string, string];
    if (kind === "D1_BOOKMARK") {
      if (BOOKMARK_PATTERN.test(value)) out.bookmark = value;
      continue;
    }
    if (!PATH_PATTERN.test(value)) continue;
    addPaths(out[LIST_FOR[kind as keyof typeof LIST_FOR]], [value]);
  }
  return out;
}

function foldStatus(s: string): RunView["status"] {
  if (s === "completed") return "completed";
  if (s === "in_progress") return "in_progress";
  return "queued"; // queued, requested, waiting, pending
}

export function createRepoClient(
  creds: AppCredentials,
  fetchFn: typeof fetch = fetch,
) {
  let tokenPromise: Promise<string> | null = null;
  const token = () => (tokenPromise ??= mintInstallationToken(creds, fetchFn));
  const repoPath = `${GITHUB_API}/repos/${creds.repo}`;

  async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
    const res = await fetchFn(`${repoPath}${path}`, {
      ...init,
      headers: {
        ...githubHeaders(await token()),
        ...(init.body ? { "content-type": "application/json" } : {}),
      },
    });
    if (!res.ok) {
      throw new GitHubError(
        `GitHub request failed (HTTP ${res.status})`,
        res.status,
      );
    }
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  async function defaultBranch(): Promise<string> {
    const repo = await api<{ default_branch?: string }>("");
    return repo.default_branch || "main";
  }

  async function latestRun(
    workflow: string,
    title: string,
  ): Promise<RawRun | null> {
    const data = await api<{ workflow_runs?: RawRun[] }>(
      `/actions/workflows/${workflow}/runs?event=workflow_dispatch&per_page=30`,
    );
    return (
      (data.workflow_runs ?? []).find((r) => r.display_title === title) ?? null
    );
  }

  /**
   * A job's log, fetched in two hops: GitHub answers with a redirect to
   * short-lived blob storage, which is followed WITHOUT the token so it
   * never leaves github.com.
   */
  async function jobLog(jobId: number): Promise<string> {
    const res = await fetchFn(`${repoPath}/actions/jobs/${jobId}/logs`, {
      headers: githubHeaders(await token()),
      redirect: "manual",
    });
    const location = res.headers.get("location");
    if (res.status >= 300 && res.status < 400 && location) {
      const blob = await fetchFn(location);
      return blob.ok ? await blob.text() : "";
    }
    return res.ok ? await res.text() : "";
  }

  /**
   * `withLogs`: on a completed run, read the markers from the logs of the
   * failed jobs and, when the run succeeded, from `reviewJob`'s log.
   */
  async function describeRun(
    run: RawRun,
    withLogs: boolean,
    reviewJob?: string,
  ): Promise<RunView> {
    const view: RunView = {
      id: run.id,
      status: foldStatus(run.status),
      conclusion: run.conclusion,
      url: run.html_url,
      createdAt: run.created_at,
      currentStep: null,
      failedStep: null,
      conflicts: [],
      workflowChanges: [],
      workflowReview: [],
      bookmark: null,
    };
    let jobs: RawJob[];
    try {
      jobs =
        (
          await api<{ jobs?: RawJob[] }>(
            `/actions/runs/${run.id}/jobs?per_page=50`,
          )
        ).jobs ?? [];
    } catch {
      return view; // status alone is still useful
    }
    for (const job of jobs) {
      const steps = job.steps ?? [];
      if (!view.currentStep && job.status === "in_progress") {
        const step = steps.find((s) => s.status === "in_progress");
        view.currentStep = step ? `${job.name} › ${step.name}` : job.name;
      }
      if (!view.failedStep && job.conclusion === "failure") {
        const step = steps.find((s) => s.conclusion === "failure");
        view.failedStep = step ? `${job.name} › ${step.name}` : job.name;
      }
    }
    if (withLogs && view.status === "completed") {
      for (const job of jobs) {
        // Markers matter when something failed (the conflict list, the
        // bookmark for a manual restore) and, on success, for the workflow
        // files to review. Other successful jobs are not read.
        const review =
          !!reviewJob &&
          run.conclusion === "success" &&
          job.name === reviewJob &&
          job.conclusion === "success";
        if (job.conclusion !== "failure" && !review) continue;
        try {
          const markers = parseLogMarkers(await jobLog(job.id));
          addPaths(view.conflicts, markers.conflicts);
          addPaths(view.workflowChanges, markers.workflowChanges);
          addPaths(view.workflowReview, markers.workflowReview);
          view.bookmark ??= markers.bookmark;
        } catch {
          // Logs are a nicety; the failed step is already reported.
        }
      }
    }
    return view;
  }

  async function openPullRequest(tag: string): Promise<PullRequestView | null> {
    const owner = creds.repo.split("/")[0]!;
    const head = encodeURIComponent(`${owner}:${updateBranchFor(tag)}`);
    const prs = await api<{ number: number; html_url: string }[]>(
      `/pulls?state=open&head=${head}&per_page=5`,
    );
    const pr = prs[0];
    return pr ? { number: pr.number, url: pr.html_url } : null;
  }

  async function dispatch(
    workflow: string,
    inputs: Record<string, string>,
  ): Promise<void> {
    const ref = await defaultBranch();
    await api<void>(`/actions/workflows/${workflow}/dispatches`, {
      method: "POST",
      body: JSON.stringify({ ref, inputs }),
    });
  }

  return {
    repo: creds.repo,
    latestRun,
    describeRun,
    openPullRequest,
    /** Dispatch khaopad-update.yml for a validated tag. */
    dispatchPrepare(tag: string) {
      if (!isValidReleaseTag(tag)) throw new Error("Invalid release tag");
      return dispatch(PREPARE_WORKFLOW, { tag });
    },
    /** Dispatch deploy.yml in publish mode for a validated tag. */
    dispatchPublish(tag: string) {
      if (!isValidReleaseTag(tag)) throw new Error("Invalid release tag");
      return dispatch(PUBLISH_WORKFLOW, {
        environment: "production",
        khaopad_update_tag: tag,
      });
    },
  };
}

export type UpdateStatus = {
  prepare: RunView | null;
  publish: RunView | null;
  pullRequest: PullRequestView | null;
  canPrepare: boolean;
  canPublish: boolean;
};

const isActive = (r: RunView | null) => !!r && r.status !== "completed";

/** Everything the page needs to know about the update to `tag`. */
export async function getUpdateStatus(
  client: RepoClient,
  tag: string,
): Promise<UpdateStatus> {
  const [prepareRun, publishRun, pullRequest] = await Promise.all([
    client.latestRun(PREPARE_WORKFLOW, prepareRunTitle(tag)),
    client.latestRun(PUBLISH_WORKFLOW, publishRunTitle(tag)),
    client.openPullRequest(tag),
  ]);
  const [prepare, publish] = await Promise.all([
    prepareRun ? client.describeRun(prepareRun, true, PREPARE_PUSH_JOB) : null,
    publishRun ? client.describeRun(publishRun, true) : null,
  ]);
  // A publish newer than the last prepare is the one that counts; an
  // older one belongs to a previous attempt.
  const publishCurrent =
    publish && prepare && publish.createdAt >= prepare.createdAt
      ? publish
      : null;
  const busy = isActive(prepare) || isActive(publish);
  return {
    prepare,
    publish: publishCurrent,
    pullRequest,
    canPrepare: !busy,
    canPublish:
      !busy &&
      prepare?.status === "completed" &&
      prepare.conclusion === "success" &&
      !!pullRequest &&
      !(publishCurrent?.conclusion === "success"),
  };
}
