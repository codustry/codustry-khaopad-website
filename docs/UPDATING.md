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
  - [6. Optional: the push App, for releases that change workflow files](#6-optional-the-push-app-for-releases-that-change-workflow-files)
- [Which runs start which](#which-runs-start-which)
- [Updating by hand](#updating-by-hand)
- [Migration rule for releases (expand/contract)](#migration-rule-for-releases-expandcontract)
- [Release notes for upgraders](#release-notes-for-upgraders)
  - [5.1](#51)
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
     request, and deploys that build to the **staging** Worker.

   A merge conflict or a failed check stops the run before anything is
   pushed. The page then shows **Needs a developer**, with the step that
   failed and the conflicted files.

   A release that changes `.github/workflows/` depends on the optional
   [push App](#6-optional-the-push-app-for-releases-that-change-workflow-files):
   - **with it**, the changes are applied like any other file. The page
     and the pull request list the workflow files the update changes, as
     a note to review them before you publish;
   - **without it**, the run stops with **Needs a developer** and the list
     of workflow files, because the workflow's own `GITHUB_TOKEN` is never
     allowed to push them;
   - **either way**, if the site has its own edits to an engine workflow
     file and the release changes that file too, the run stops with that
     file listed as a conflict, even if git could merge it. A developer
     merges it by hand.

3. **Publish** (after you have checked staging) dispatches `deploy.yml`
   with `environment=production` and `khaopad_update_tag=vX.Y.Z`. That run:
   1. checks that the update branch still contains the default branch and
      has an open pull request;
   2. runs the usual gate (check, lint, test, build) on the branch, and
      later deploys exactly that build;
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
workflows do the writing, with their own short-lived `GITHUB_TOKEN` (or
the optional push App of step 6). When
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
  Prepare run fails at "Open or update pull request". (With the push App
  from step 6, the App opens the pull request and this is not needed.)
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
  - `CI_RUNS_ON` (optional), e.g. `["self-hosted","mac"]`, to run the
    install, checks and build of Prepare, Publish and CI on your own
    self-hosted runner. Unset means GitHub-hosted. Ignored on public
    repositories and for pull requests from forks.
- **Secret** `RUNNER_STATUS_TOKEN` (optional, with `CI_RUNS_ON`): a
  fine-grained token with **Self-hosted runners: Read-only** on the
  organization. With it, the runs fall back to GitHub-hosted when your
  runner is offline instead of waiting for it. See
  [Self-hosted runner](DEPLOYMENT.md#self-hosted-runner-optional).
- **Branch protection** on the default branch: Publish merges the pull
  request with the workflow's `GITHUB_TOKEN`, or with the push App's token
  when that is set up (step 6). If a rule blocks that merge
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
- `.github/workflows/pick-runner.yml` (called by the other workflows)
- the publish mode in `.github/workflows/deploy.yml` (the
  `khaopad_update_tag` input and the steps around the deploy)
- `scripts/khaopad-update-merge.sh` and `scripts/khaopad-health-check.sh`

They arrive with the engine release that introduces this feature. The
updater cannot install them itself (see [security notes](#security-notes)),
so make that one update by hand. If your site's `deploy.yml` has diverged
from the engine's, copy the publish-mode parts across.

### 6. Optional: the push App, for releases that change workflow files

Without this, Prepare stops with **Needs a developer** whenever a release
changes a file in `.github/workflows/`, and a developer applies that
update by hand. With it, Prepare applies those changes and lists them for
review.

This is a **second** GitHub App, separate from the one in step 1. The
step 1 App lives in the Worker and can only start runs and read their
status. This one lives in GitHub's own secret store and is used only by
the Prepare job that pushes the update branch, and by the Publish job
that merges the pull request. Do not reuse one App for both: a key on
the Worker should never be able to change workflow files.

Create it once per organisation:

1. GitHub → your organisation → **Settings → Developer settings → GitHub
   Apps → New GitHub App**.
2. **GitHub App name**: e.g. `acme-khaopad-push`. **Homepage URL**: any
   URL you own.
3. **Webhook**: untick **Active**. The App receives no events.
4. **Repository permissions**. Set exactly these and leave everything
   else as _No access_:

   | Permission        | Access             | Used for                                                   |
   | ----------------- | ------------------ | ---------------------------------------------------------- |
   | **Contents**      | **Read and write** | push the `khaopad-update/*` branch; merge the pull request |
   | **Pull requests** | **Read and write** | open and update the update pull request; merge it          |
   | **Workflows**     | **Read and write** | push and merge changes to files in `.github/workflows/`    |
   | **Metadata**      | **Read-only**      | mandatory for every App; GitHub selects it for you         |

   Leave all **Organization** and **Account** permissions as _No access_.
   Subscribe to no events.

5. **Where can this GitHub App be installed?**: **Only on this account**.
   Click **Create GitHub App**.
6. On the App's page, note the **App ID** (the **Client ID**, `Iv…`, also
   works). Under **Private keys**, click **Generate a private key**; a
   `.pem` file downloads.
7. **Install App** → pick the organisation → **Only select
   repositories** → select each site repository that should use it.
8. Organisation → **Settings → Secrets and variables → Actions**:
   - **Variables** tab → **New organization variable**:
     `KHAOPAD_UPDATER_PUSH_APP_ID` = the App ID. Repository access: the same
     site repositories.
   - **Secrets** tab → **New organization secret**:
     `KHAOPAD_UPDATER_PUSH_APP_PRIVATE_KEY` = the whole content of the `.pem`
     file, from `-----BEGIN` to `END … KEY-----`. Repository access:
     **Selected repositories**, the same site repositories.
9. Delete the downloaded `.pem`. GitHub keeps the only copy you need.

A repository variable or secret with the same name overrides the
organisation one, which is how a single repository can use a different
App. Both must be set: with only one of them, the workflows behave as if
there were no App.

To check it: press **Prepare** for a release. The `validate` job's log
says "Updater push App configured" and the `push` job has a "Mint
updater push App token" step that succeeded.

Note: these names are GitHub Actions settings, and the `PUSH` in them
keeps them apart from the Worker's `KHAOPAD_UPDATER_APP_ID` from step 4,
which is for the step 1 App. Do not copy one into the other.

## Which runs start which

GitHub does not start workflows for pushes or pull requests made with a
workflow's own `GITHUB_TOKEN`. It does for the push App's token, as it
would for a person. The update flow is built so that this never runs
anything twice and never loops:

| Action                                      | Token               | Starts                                                                                                                               |
| ------------------------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Prepare / Publish button                    | Worker App (step 1) | one `khaopad-update.yml` or `deploy.yml` run (`workflow_dispatch`)                                                                   |
| Prepare pushes `khaopad-update/vX.Y.Z`      | `GITHUB_TOKEN`      | nothing                                                                                                                              |
| Prepare pushes `khaopad-update/vX.Y.Z`      | push App            | `ci.yml` once on the pull request (`opened` for a new one, `synchronize` after a new push). Its `push` trigger is for `main` only    |
| Prepare updates the pull request body       | either              | nothing (`edited` is not a `ci.yml` trigger)                                                                                         |
| Publish merges the pull request into `main` | `GITHUB_TOKEN`      | nothing                                                                                                                              |
| Publish merges the pull request into `main` | push App            | nothing: the merge commit message carries `[skip ci]`, so no push-triggered workflow (CI, or a deploy on push) ships the build again |

`khaopad-update.yml` and `deploy.yml` are `workflow_dispatch` only, so
no push or pull request can start them. If your site changed `ci.yml` or
`deploy.yml` to run on other branches or events, check this table
against your triggers.

With the push App, the CI run on the update pull request is the normal
pull request check. If branch protection requires that check, it now
passes on update pull requests too; with `GITHUB_TOKEN` it never ran.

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

## Release notes for upgraders

The GitHub release notes list what is new. This section lists only what
you must do, or must know, when you move a site up to that release.

### 5.1

**Migration `0074_admin_locale`** adds a nullable `users.admin_locale`
column (additive, so it follows the expand/contract rule). Apply it to the
remote D1 **before** the new code serves traffic. One-click **Publish**
does this for you. By hand, run `pnpm run db:migrate:remote` before
`wrangler deploy`.

**The admin now has its own language, separate from the storefront.** It
is chosen in this order: the user's saved choice (Admin → Profile), the
`KP_ADMIN_LOCALE` cookie (set by the admin's language toggle, scoped to
`/admin`), the browser's `Accept-Language`, then the new optional
`ADMIN_DEFAULT_LOCALE` var, which defaults to `th`. See
[I18N.md](I18N.md) and [DEPLOYMENT.md](DEPLOYMENT.md).

This changes what existing admins see after the upgrade:

- The admin no longer reads the storefront's `PARAGLIDE_LOCALE` cookie, so
  a language picked in the 5.0 admin is not carried over. Nobody has a
  saved choice or a `KP_ADMIN_LOCALE` cookie yet.
- In 5.0 the admin fell back to `DEFAULT_LOCALE` (usually `en`). In 5.1 it
  falls back to `ADMIN_DEFAULT_LOCALE`, which is `th` when unset. An admin
  whose browser does not ask for English or Thai first will now see Thai,
  even on a site whose `DEFAULT_LOCALE` is `en`.

**To keep the 5.0 behaviour** on an English-first site, set the fallback
in `wrangler.toml`:

```toml
[vars]
ADMIN_DEFAULT_LOCALE = "en"
```

Each admin can also pick a language once in Admin → Profile; that choice
is saved on their account and wins over everything else.

**Stores: check that Shop is switched on before you upgrade.** The shop is
an optional plugin, off unless it is switched on under **Admin → Settings
→ Features → Shop** (the `enabledPlugins` site setting). Before 5.1 only the admin
side obeyed that switch; the storefront shop answered whether it was on or
not. From 5.1, while Shop is off the storefront has no shop at all:

- `/{locale}/products`, `/products/{slug}`, `/collections`, `/cart`,
  `/checkout`, `/order/…`, `/lookup` and `/account`, the bare redirects
  (`/cart`, `/checkout`, `/lookup`, `/order/…`, `/discount/{code}`), every
  `/api/shop/*` and `/api/public/shop/*` endpoint (webhooks and the cron
  sweep included), `/api/reviews` and the product feeds (`/feeds/…`)
  answer **404**;
- the default header shows no Shop link, cart or account icon, header
  search makes no product suggestions, and search, the sitemap, IndexNow,
  `/agents.md`, `/llms.txt`, the home page and blog product cards list no
  products or collections;
- no cart cookie or cart row is created.

Switching Shop on brings all of it back on the next request; settings are
read per request, so no redeploy is needed. Links you added yourself in
Admin → Navigation are never hidden.

**How to tell which kind of site you have:**

- **Before upgrading (5.0):** Admin → Settings → Features. If the site
  sells online, Shop must be on. A store whose admin sidebar has no Shop
  group has it off and will lose its storefront shop on upgrade.
- **After upgrading, staging or production:** `GET /api/health` now
  reports the site type, e.g.
  `"plugins":["shop"],"features":{"shop":true}`. The one-click updater's
  staging health check prints this as **Site type** in the run log and
  summary. For a store it must read `"shop":true` before you press
  **Publish**. The staging Worker has its own database, so switch Shop on
  in the staging admin too, then open `/en/products` and `/en/cart` on
  staging: both must answer 200.

`pnpm run guard:head` checks `/en/products` by default. On a site with
Shop off, point it at pages the site has:
`HEAD_GUARD_ROUTES=/en,/th,/en/blog pnpm run guard:head`.

Sites that replaced an engine shop route with their own file (a company
catalogue at `/{locale}/products`, say) are not affected on that route:
the check is one `await requireShopEnabled(locals)` line at the top of
each engine shop file, never a URL rule, so a file you wrote yourself has
no such line. If your file started as a copy of the engine's, the merge
may add that line to it; delete it if the page must work with Shop off.

## When something goes wrong

**Prepare says "Needs a developer" with conflicted files.** Check out the
branch the run names (or create it as in [updating by
hand](#updating-by-hand)), resolve the conflicts, push to
`khaopad-update/vX.Y.Z`, then press **Prepare again**. It builds on your
fix.

**Prepare stops on workflow files.** The release changes
`.github/workflows/` and the [push App](#6-optional-the-push-app-for-releases-that-change-workflow-files)
is not set up. The workflow's `GITHUB_TOKEN` is not allowed to push those
changes (GitHub requires the `workflows` permission, which that token
never has). Set up the push App and press **Prepare again**, or do this
update by hand.

**Prepare lists a workflow file as a conflict.** The site has its own
edits to that engine workflow file, and the release changes it too. Even
when git merges the two cleanly, the result is a mix nobody wrote, in a
file that runs with the repository's secrets, so the updater stops.
Merge the file by hand on `khaopad-update/vX.Y.Z` (keep your edits, take
the release's), push, and press **Prepare again**: it builds on your
branch. Without the push App, that update is done by hand.

**Prepare succeeded and lists workflow files to review.** The push App
applied them. Read their diff in the pull request before you press
Publish, as you would review any change to CI or deploy.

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
  only given to jobs that install with `--ignore-scripts` and deploy the
  checked build instead of building again.
- With `CI_RUNS_ON` set, only the job that runs dependency code moves to
  your self-hosted runner. The jobs that hold the Cloudflare token or a
  write token stay on fresh GitHub-hosted VMs, because a self-hosted
  machine keeps its state between jobs. The self-hosted job checks out
  without saving credentials and cleans its workspace when it ends.
- Pushes to the update branch are fast-forward only, so a developer's
  commits there are never overwritten.
- The push App's private key is an **organisation-wide** credential: it
  can mint a token for any repository the App is installed on, with
  permission to change workflow files, which run with that repository's
  secrets. Install the App only on the site repositories, give the
  organisation secret access only to them, and rotate the key (generate
  a new one, update the secret, delete the old one on the App's page) if
  it may have leaked.
- The key is read only by the `push` job of `khaopad-update.yml` and the
  `merge-update` job of `deploy.yml`. Both always run on fresh
  GitHub-hosted VMs, never on a `CI_RUNS_ON` self-hosted runner, and run
  no dependency code. The verify job, which installs and runs
  dependencies, never sees it: the `validate` job passes on only whether
  the App is configured.
- Each run mints its own installation token with
  `actions/create-github-app-token` (pinned by commit SHA), scoped to the
  current repository only and to `contents:write`,
  `pull-requests:write` and `workflows:write`. It expires within an hour
  and the action revokes it when the job ends.
