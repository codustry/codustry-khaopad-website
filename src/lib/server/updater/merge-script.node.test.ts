/**
 * scripts/khaopad-update-merge.sh against throwaway git repositories:
 * an "engine" with release tags, the site's remote, and the site's
 * checkout. Pins how a release that changes .github/workflows is handled:
 *  - with the push App (ALLOW_WORKFLOW_CHANGES=true): merged, exit 0,
 *    files reported as KHAOPAD_WORKFLOW_REVIEW;
 *  - without it: exit 3 and KHAOPAD_WORKFLOW_CHANGE, as before;
 *  - a workflow file the site edited and the release changes: exit 2 and
 *    KHAOPAD_CONFLICT, even with the App and a clean git merge.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SCRIPT = fileURLToPath(
  new URL("../../../../scripts/khaopad-update-merge.sh", import.meta.url),
);

// Isolated from the developer's git config (signing, hooks, default branch).
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

let root: string;
let engine: string;
let site: string;

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd, env: GIT_ENV, encoding: "utf8" });
}

function write(repo: string, path: string, content: string) {
  const file = join(repo, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, content);
}

function commit(repo: string, message: string) {
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", message);
}

const CI_V1 =
  "name: CI\non: [push]\njobs:\n  test:\n    runs-on: ubuntu-latest\n";
const DEPLOY_V1 =
  "name: Deploy\non: [workflow_dispatch]\njobs:\n  deploy:\n    runs-on: ubuntu-latest\n    steps:\n      - run: echo one\n";

/**
 * Engine v1.0.0 -> site repo (remote + checkout) -> engine v1.1.0, which
 * changes ci.yml and the last line of deploy.yml. `siteEdits` runs on the
 * site checkout and is pushed before the update.
 */
function setup(siteEdits?: (repo: string) => void) {
  git(root, "init", "-q", "-b", "main", engine);
  write(engine, ".github/workflows/ci.yml", CI_V1);
  write(engine, ".github/workflows/deploy.yml", DEPLOY_V1);
  write(engine, "src/app.ts", "export const v = 1;\n");
  commit(engine, "engine v1.0.0");
  git(engine, "tag", "v1.0.0");

  const remote = join(root, "site.git");
  git(root, "clone", "-q", "--bare", engine, remote);
  git(root, "clone", "-q", remote, site);
  write(site, "src/site.ts", "export const brand = 'acme';\n");
  commit(site, "site files");
  siteEdits?.(site);
  git(site, "push", "-q", "origin", "main");
  git(site, "fetch", "-q", "origin");

  write(
    engine,
    ".github/workflows/ci.yml",
    CI_V1 + "    timeout-minutes: 10\n",
  );
  write(
    engine,
    ".github/workflows/deploy.yml",
    DEPLOY_V1.replace("echo one", "echo two"),
  );
  write(engine, "src/app.ts", "export const v = 2;\n");
  commit(engine, "engine v1.1.0");
  git(engine, "tag", "v1.1.0");
}

function runMerge(allow?: "true") {
  const out = join(root, "out.txt");
  const summary = join(root, "summary.md");
  writeFileSync(out, "");
  writeFileSync(summary, "");
  const res = spawnSync("bash", [SCRIPT], {
    cwd: site,
    encoding: "utf8",
    env: {
      ...GIT_ENV,
      TAG: "v1.1.0",
      DEFAULT_BRANCH: "main",
      UPSTREAM_URL: engine,
      GITHUB_OUTPUT: out,
      GITHUB_STEP_SUMMARY: summary,
      ...(allow ? { ALLOW_WORKFLOW_CHANGES: allow } : {}),
    },
  });
  const markers = (kind: string) =>
    res.stdout
      .split("\n")
      .filter((l) => l.startsWith(`KHAOPAD_${kind} `))
      .map((l) => l.slice(`KHAOPAD_${kind} `.length));
  return {
    status: res.status,
    stdout: res.stdout,
    output: readFileSync(out, "utf8"),
    summary: readFileSync(summary, "utf8"),
    review: markers("WORKFLOW_REVIEW"),
    blocked: markers("WORKFLOW_CHANGE"),
    conflicts: markers("CONFLICT"),
  };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "khaopad-merge-test-"));
  engine = join(root, "engine");
  site = join(root, "site");
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("khaopad-update-merge.sh and workflow files", () => {
  it("with the push App: applies the workflow changes and lists them for review", () => {
    setup();
    const r = runMerge("true");
    expect(r.status).toBe(0);
    expect(r.review).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/deploy.yml",
    ]);
    expect(r.blocked).toEqual([]);
    expect(r.conflicts).toEqual([]);
    expect(r.output).toMatch(/^tree=[0-9a-f]{40}$/m);
    expect(r.output).toContain("branch=khaopad-update/v1.1.0");
    expect(r.summary).toContain("Review: workflow files this update changes");
    // The merged branch really carries the release's workflow files.
    expect(
      readFileSync(join(site, ".github/workflows/deploy.yml"), "utf8"),
    ).toContain("echo two");
    expect(git(site, "rev-parse", "--abbrev-ref", "HEAD").trim()).toBe(
      "khaopad-update/v1.1.0",
    );
  });

  it("without the push App: stops with exit 3, as before", () => {
    setup();
    const r = runMerge();
    expect(r.status).toBe(3);
    expect(r.blocked).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/deploy.yml",
    ]);
    expect(r.review).toEqual([]);
    expect(r.output).toBe("");
    expect(r.summary).toContain("Needs a developer: workflow files changed");
  });

  it("a workflow file the site edited and the release changes is a conflict, even when git merges it cleanly", () => {
    // The site edits the top of deploy.yml; the release edits its last
    // line. git merges that without a conflict, the script must not.
    setup((repo) => {
      write(
        repo,
        ".github/workflows/deploy.yml",
        DEPLOY_V1.replace("name: Deploy", "name: Deploy (acme)"),
      );
      commit(repo, "site: rename deploy workflow");
    });
    const r = runMerge("true");
    expect(r.status).toBe(2);
    expect(r.conflicts).toEqual([".github/workflows/deploy.yml"]);
    expect(r.review).toEqual([]);
    expect(r.output).toBe("");
    expect(r.summary).toContain("workflow files changed on both sides");
  });

  it("a site-only workflow edit the release does not touch is not a conflict", () => {
    setup((repo) => {
      write(
        repo,
        ".github/workflows/site-only.yml",
        "name: Site\non: [workflow_dispatch]\n",
      );
      commit(repo, "site: own workflow");
    });
    const r = runMerge("true");
    expect(r.status).toBe(0);
    expect(r.conflicts).toEqual([]);
    expect(r.review).toEqual([
      ".github/workflows/ci.yml",
      ".github/workflows/deploy.yml",
    ]);
  });
});
