# Updating Khao Pad

Each site runs in its own repository: a full copy of the engine plus the
site's own files. A site moves to a new engine release by merging that
release's tag. You can do this by hand with git, or from the admin with
**one-click update** (Admin → Settings → Updates). The admin route does
the same merge, with checks, a staging deploy and a guarded production
deploy around it.

- [How one-click update works](#how-one-click-update-works)
- [Setting it up](#setting-it-up)
  - [1. Create the GitHub App](#1-create-the-github-app)
  - [2. Install it on the site repository](#2-install-it-on-the-site-repository)
  - [3. Repository settings, secrets and variables](#3-repository-settings-secrets-and-variables)
  - [4. Worker secrets and variables](#4-worker-secrets-and-variables)
  - [5. Add the workflows](#5-add-the-workflows)
- [Updating by hand](#updating-by-hand)
- [Migration rule for releases (expand/contract)](#migration-rule-for-releases-expandcontract)
- [When something goes wrong](#when-something-goes-wrong)
- [Security notes](#security-notes)

## How one-click update works

The page is for **super_admin only**. Every button press is written to the
audit log (`updater.prepare`, `updater.publish`), including refused ones.

1. **Check.** The page reads the GitHub Releases of `codustry/khaopad`
   (public, no token) and compares them with the running version, which
   comes from `package.json` `version`. The result is cached in KV for a
   day, so GitHub is asked at most once a day. Newer releases are listed
   with their release notes, rendered as sanitised markdown.
2. **Prepare** dispatches `.github/workflows/khaopad-update.yml` in the
   site's own repository. The workflow:
   - checks that the tag matches `^v\d+\.\d+\.\d+$` and is a published
     release of `codustry/khaopad`;
   - merges the tag into the branch `khaopad-update/vX.Y.Z`. If the branch
     already exists, it builds on it, so a fix a developer pushed there is
     kept;
   - runs `pnpm install`, the Paraglide compile, `svelte-check` (0 errors),
     vitest and the build;
   - if all of that passes, pushes the branch, opens or updates a pull
     request, and deploys the branch to the **staging** Worker.

   A merge conflict, a failed check, or a change to `.github/workflows/`
   stops the run before anything is pushed. The page then shows **Needs a
   developer**, with the step that failed and the conflicted files.

3. **Publish** (after you have checked staging) dispatches `deploy.yml`
   with `environment=production` and `khaopad_update_tag=vX.Y.Z`. That run:
   1. checks that the update branch still contains the default branch and
      has an open pull request;
   2. runs the usual gate (check, lint, test, build) on the branch;
   3. records a **D1 Time Travel bookmark** (`wrangler d1 time-travel
info`) and writes it in the run summary. Without a bookmark it does
      not continue;
   4. applies the D1 migrations;
   5. deploys the Worker;
   6. health-checks `/api/health?strict=1` with a cache-busting query
      string;
   7. if the deploy or the health check fails, runs `wrangler rollback` to
      the version that was live before, and reports the bookmark for a
      manual database restore. The database is **not** restored
      automatically;
   8. if it is healthy, merges the update pull request.

The page polls the workflow runs through the GitHub API every 15 seconds
while a run is active. It shows the current step, a link to the run, the
pull request, and the staging URL.

Without the GitHub App secrets, the page still shows the available version
and its notes, together with the git commands below. It shows no buttons.

## Setting it up

You need admin rights on the site repository, plus a Cloudflare API token
that already deploys the site.

### 1. Create the GitHub App

Create one App per organisation. It can serve every site repository in
that organisation.

GitHub → your organisation → **Settings → Developer settings → GitHub
Apps → New GitHub App**:

| Field                                   | Value                                         |
| --------------------------------------- | --------------------------------------------- |
| GitHub App name                         | e.g. `acme-khaopad-updater`                   |
| Homepage URL                            | any URL you own                               |
| Webhook                                 | **untick Active**. The App receives no events |
| Where can this GitHub App be installed? | **Only on this account**                      |

**Repository permissions**. Set exactly these and leave everything else
as _No access_:

| Permission        | Access             | Used for                                                                                                           |
| ----------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| **Actions**       | **Read and write** | dispatch `khaopad-update.yml` / `deploy.yml`; read runs, jobs and job logs (status, conflicted files, D1 bookmark) |
| **Contents**      | **Read-only**      | read the repository's default branch                                                                               |
| **Pull requests** | **Read-only**      | find the open `khaopad-update/*` pull request                                                                      |
| **Metadata**      | **Read-only**      | mandatory for every App; GitHub selects it for you                                                                 |

Leave all **Organization** and **Account** permissions as _No access_, and
subscribe to no events.

The App cannot push code, merge pull requests or read secrets. The
workflows do the writing, with their own short-lived `GITHUB_TOKEN`. When
the Worker mints an installation token, it narrows the token again to the
one repository in `KHAOPAD_UPDATER_REPO` and to exactly the permissions
above.

After creating the App:

- Note the **App ID** on the App's page. The Client ID (`Iv…`) also works.
- Under **Private keys**, click **Generate a private key**. A `.pem` file
  downloads. Treat it like a password. You set it as a Worker secret in
  step 4 and should not keep it anywhere else.

### 2. Install it on the site repository

On the App's page, choose **Install App**, pick the organisation, choose
**Only select repositories**, and select the site repository.

After installing, the browser shows
`https://github.com/organizations/<org>/settings/installations/<id>`. The
number at the end is the **installation ID**.

### 3. Repository settings, secrets and variables

In the site repository:

- **Settings → Actions → General → Workflow permissions**: tick **Allow
  GitHub Actions to create and approve pull requests**. Without it the
  Prepare run fails at "Open or update pull request".
- **Settings → Environments**: `staging` and `production` must exist.
  `deploy.yml` uses them already. A required-reviewer rule on
  `production` still applies: Publish waits for that approval.
- **Secrets** (repository or environment): `CLOUDFLARE_API_TOKEN` and
  `CLOUDFLARE_ACCOUNT_ID`. For Publish, the token needs **Workers Scripts —
  Edit** and **D1 — Edit**: the bookmark and the migrations both use D1.
- **Variables**:
  - `STAGING_PUBLIC_URL`, e.g. `https://staging.example.com`. The staging
    health check uses it.
  - `PRODUCTION_PUBLIC_URL`, e.g. `https://www.example.com`. Publish
    requires it, because the health check probes it.
  - `RUN_D1_MIGRATIONS=true` to migrate staging during Prepare and on
    normal deploys. Publish always migrates.
- **Branch protection** on the default branch: Publish merges the pull
  request with the workflow's `GITHUB_TOKEN`. If a rule blocks that merge
  (required reviews, required checks that do not run on bot pull
  requests), production stays healthy on the new code, and the run tells
  you to merge the pull request by hand.

### 4. Worker secrets and variables

Set these on the **production** Worker. That is the admin you will use.

```bash
npx wrangler secret put KHAOPAD_UPDATER_APP_ID --env production          # e.g. 123456
npx wrangler secret put KHAOPAD_UPDATER_INSTALLATION_ID --env production # e.g. 78901234
npx wrangler secret put KHAOPAD_UPDATER_PRIVATE_KEY --env production < ~/Downloads/acme-khaopad-updater.*.private-key.pem
```

Then delete the downloaded `.pem`.

In `wrangler.toml`, under `[env.production.vars]`:

```toml
KHAOPAD_UPDATER_REPO = "acme/site-repo"                    # owner/name
KHAOPAD_UPDATER_STAGING_URL = "https://staging.example.com" # optional; linked after Prepare
```

For local development, put the same names in `.dev.vars`. Never commit
that file.

### 5. Add the workflows

The site repository needs, on its default branch:

- `.github/workflows/khaopad-update.yml`
- the publish mode in `.github/workflows/deploy.yml` (the
  `khaopad_update_tag` input and the steps around the deploy)
- `scripts/khaopad-update-merge.sh` and `scripts/khaopad-health-check.sh`

They arrive with the engine release that introduces this feature. The
updater cannot install them itself (see [security notes](#security-notes)),
so make that one update by hand. If your site's `deploy.yml` has diverged
from the engine's, copy the publish-mode parts across.

## Updating by hand

This is the same merge the Prepare workflow does. Replace `v4.7.0` with
the release you want:

```bash
git fetch --no-tags https://github.com/codustry/khaopad.git "refs/tags/v4.7.0:refs/tags/v4.7.0"
git switch -c khaopad-update/v4.7.0 origin/main
git merge --no-edit v4.7.0
pnpm install
pnpm exec paraglide-js compile --project ./project.inlang --outdir ./src/lib/paraglide
pnpm run check && pnpm run test && pnpm run build
git push -u origin khaopad-update/v4.7.0
```

Open a pull request, deploy the branch to staging, then deploy production
(apply migrations first) and merge. If one-click update is set up, you can
instead press **Prepare again** after pushing: it builds on your branch,
re-runs the checks, and then enables **Publish**.

## Migration rule for releases (expand/contract)

Publish deploys new code **after** applying its migrations. If the health
check fails, the code is rolled back but the **schema is not**. So, for a
while, the previous code runs against the new schema. Two things follow:

1. **Every release must run correctly against the previous release's
   schema**, and
2. **the previous release must run correctly against the new release's
   schema.**

Together these make a code rollback always safe, with no database restore.
Engine contributors follow **expand/contract** for every migration:

- **Expand** (in release N): only additive, backward-compatible changes.
  - Add new tables, and new columns that are nullable or have a default.
  - Add indexes.
  - Backfill data in a way that old code ignores.
  - Code in release N must work whether or not the backfill is complete.
  - A backfill in a migration runs once, but the previous release keeps
    writing rows in the old shape after it: between the migration step
    and the new Worker going live, and after a code rollback. Release N
    must also handle those rows when it meets them (repair them lazily,
    as `repairUnledgeredPaidOrders` and `adoptLegacyBackInStock` do).
  - A backfill is one statement under D1's 30-second limit. Never use a
    per-row correlated subquery on a column with no index; compute it
    once with `GROUP BY` and join it.
- **Switch** (release N or later): code starts reading and writing the new
  shape. Old columns keep being written while any supported previous
  release still reads them.
- **Contract** (release N+1 or later, never in the same release as the
  expand): drop the old columns or tables once no release you might roll
  back to still uses them.

In one release, never:

- rename or drop a column or table that the previous release reads;
- add a `NOT NULL` column without a default;
- change a column's type or meaning in place;
- tighten a constraint (`UNIQUE`, `CHECK`, foreign key) that existing rows
  or the previous release's writes could violate.

A rename is three releases: add the new column (and dual-write), switch
reads, then drop the old column. If a change truly cannot be done this
way, the release notes must say so in bold, and that release must be
updated by hand with a planned database restore window, not with Publish.

Reviewers: a pull request that adds a file under `drizzle/` must state in
its description which phase each statement belongs to.

## When something goes wrong

**Prepare says "Needs a developer" with conflicted files.** Check out the
branch the run names (or create it as in [updating by
hand](#updating-by-hand)), resolve the conflicts, push to
`khaopad-update/vX.Y.Z`, then press **Prepare again**. It builds on your
fix.

**Prepare stops on workflow files.** The release changes
`.github/workflows/`. The workflow's `GITHUB_TOKEN` is not allowed to push
those changes (GitHub requires the `workflows` permission, which that
token never has), and they deserve a human review anyway. Do this update
by hand.

**Prepare fails at a check (svelte-check, tests, build).** Usually a
site-specific file no longer fits the new engine. Fix it on the update
branch and press Prepare again.

**Publish fails before the deploy** (gate, bookmark, migrations). Live
traffic never saw the new code. If the migration step failed partway, the
database may be partly migrated. Because of the expand/contract rule this
is harmless to the running code, but you can restore with the bookmark (see
below).

**Publish fails at or after the deploy.** The workflow has already run
`wrangler rollback`, so the code is back on the previous version. Under
the expand/contract rule that is enough. To also undo the migrations:

```bash
npx wrangler d1 time-travel restore <database> --env production --bookmark=<bookmark>
```

The bookmark is in the run summary and on the admin page. A restore also
drops every write made after the bookmark (orders, form submissions), so
check what happened in that window first.

**Publish deployed but could not merge the pull request.** Production
runs the update branch. Merge the pull request by hand so the default
branch matches production. Until you do, a normal deploy from the default
branch would put the old code back.

**The page says GitHub refused the request (401/403/404).** Check the
App's permissions (table above), that it is installed on the repository in
`KHAOPAD_UPDATER_REPO`, and that both workflow files exist on the default
branch.

## Security notes

- Only `super_admin` can open the page or press its buttons. Both buttons
  are SvelteKit form actions, so SvelteKit's origin check protects them
  against CSRF. Every attempt is audit-logged.
- The Worker mints a fresh installation token on each request. It signs
  an RS256 JWT with WebCrypto, and the token is narrowed to one repository
  and `actions:write`, `contents:read`, `pull_requests:read`. The token is
  never cached, logged, stored or sent to the browser. Job logs are
  fetched from GitHub's redirect target without the token.
- The tag is checked against `^v\d+\.\d+\.\d+$` and against the published
  releases of `codustry/khaopad`: by the page before it dispatches, and
  again by the workflow. Workflow inputs reach shell steps only through
  `env:`, never as `${{ }}` inside a script.
- Prepare runs dependency code (install scripts, tests, build) in a job
  with a read-only token and no secrets. The job that pushes repeats the
  merge without installing anything, and pushes only if the result is
  byte-for-byte the tree that passed the checks. The Cloudflare token is
  only given to jobs that install with `--ignore-scripts`.
- Pushes to the update branch are fast-forward only, so a developer's
  commits there are never overwritten.
