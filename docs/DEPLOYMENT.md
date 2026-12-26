# Deployment

> **Status: draft** — expanded reference for the config layers. The README has the short version.

## The four config layers

Config lives in four different places depending on what it is. Know which goes where:

| Layer                  | Where                                   | Scope       | Examples                                                                                                   |
| ---------------------- | --------------------------------------- | ----------- | ---------------------------------------------------------------------------------------------------------- |
| Bindings               | `wrangler.toml` `[[d1_databases]]` etc. | Per project | `DB`, `MEDIA_BUCKET`, `CONTENT_CACHE`                                                                      |
| Plain vars             | `wrangler.toml` `[vars]`                | Per project | `CONTENT_MODE`, locales, URLs                                                                              |
| Cloudflare secrets     | `wrangler secret put`                   | Per project | `BETTER_AUTH_SECRET`, `CRON_SECRET`, optional `META_CAPI_TOKEN` / `TIKTOK_EVENTS_TOKEN` / `GA4_API_SECRET` |
| GitHub Actions secrets | GitHub repo/org → Settings → Secrets    | CI only     | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`                                                            |

**Secrets are never committed.** They live either in Cloudflare's encrypted secret store (runtime) or in GitHub's (CI). Plain vars in `wrangler.toml [vars]` are considered public — treat them like anything else in the repo.

## Why bindings aren't auto-generated

Khao Pad is a **template**, not a hosted service. Each fork provisions its own Cloudflare resources:

- `wrangler d1 create <db-name>` — returns a `database_id`
- `wrangler r2 bucket create <bucket>` — bucket name is the key, no ID
- `wrangler kv namespace create <name>` — returns an `id`

The IDs go into `wrangler.toml`. Your Worker code never sees account IDs or API tokens — Cloudflare injects the bindings into `platform.env` at runtime based on the binding names.

`pnpm setup` runs all three commands and prints the IDs to paste. For forks this is a one-time step per environment (prod, staging, etc.).

## The 503 config guard

What happens when a route loads but `platform.env` is missing a binding? Without protection, SvelteKit would throw at the first `env.DB.prepare(...)` call and render an opaque 500 stack trace. That's a terrible first-run experience for someone who just cloned the repo and ran `pnpm dev` without Wrangler.

Fix: `configurationGuardHook` in `src/hooks.server.ts` + `validatePlatformEnv` in `src/lib/server/config/platform-status.ts`. Flow:

1. `bindingsHook` calls `validatePlatformEnv(env)` — returns `{ ok: true }` or `{ ok: false, message, missing: [...] }`.
2. If not OK, we install null placeholder services on `locals` (so anything that reaches for `locals.content` gets a `throw new Error("not configured")` instead of a null-deref) and mark `locals.platformReady = false`.
3. `configurationGuardHook` sees the flag and returns a friendly 503 page — HTML for normal pages, JSON for API routes — listing exactly which vars/bindings are missing.

The exempt list (`/@`, `/_app`, `/node_modules`, `/src/`, `/favicon.png`) is for Vite's dev server so HMR still works while you fix your config.

## Local dev: two ways

```bash
pnpm wrangler:dev       # with D1/R2/KV simulators
pnpm dev                # plain Vite, no bindings
```

**`pnpm wrangler:dev` (recommended).** Wrangler spins up local simulators for D1 (SQLite file in `.wrangler/`), R2 (filesystem dir), and KV (filesystem dir). Reads `[vars]` from `wrangler.toml`. Reads secrets from `.dev.vars` (gitignored). The production `database_id` and KV `id` are ignored locally — resources are scoped to the binding name.

Create `.dev.vars` once:

```
BETTER_AUTH_SECRET=dev-local-only-not-a-real-secret
```

**`pnpm dev` (plain Vite).** No Cloudflare runtime at all. `platform.env` is undefined, so the 503 screen renders. Useful for working on purely client-side Svelte code without needing Wrangler, and for verifying the 503 page itself still looks right.

## CI deploy pipeline

`.github/workflows/deploy.yml` runs four sequential jobs: **gate → resolve-env → deploy → smoke-test**. A small **Pick runner** job before the gate decides where the gate runs (see [Self-hosted runner](#self-hosted-runner-optional)).

| Trigger                      | Target env   | Notes                                      |
| ---------------------------- | ------------ | ------------------------------------------ |
| Push to `main`               | `staging`    | Automatic after every merge                |
| Tag `v*.*.*` (e.g. `v1.2.0`) | `production` | Cut a release tag to promote               |
| `workflow_dispatch` (manual) | your choice  | Select `staging` or `production` in the UI |

**Jobs:**

1. **gate** — install, Paraglide compile, `svelte-check`, `eslint`, `prettier`, `vite build`, then uploads `.svelte-kit` as the `worker-build` artifact. If any fail, nothing deploys. Same checks as `ci.yml` so PRs and deploys never disagree.
2. **resolve-env** — emits `environment` (`staging` / `production`) and `public_url` (from repo Variables) as step outputs.
3. **deploy** — attaches to a GitHub Environment (same name), downloads the gate's `worker-build` artifact (it does not build again), applies pending D1 migrations via `wrangler d1 migrations apply --env <target>`, then `wrangler deploy --env <target>`. Add required-reviewer protection on the `production` environment in repo Settings → Environments to gate prod behind an approval.
4. **smoke-test** — curls the public URL up to 6× with 10s backoff. `2xx`, `3xx`, and `503` all count as "Worker responded" (503 = Khao Pad's config-guard page, which still means the Worker itself is live). `000`/`5xx-other` fails the run. It then checks out the repo and runs `scripts/head-guard.mjs` against the same URL; the job's result is the guard's exit code.

**Hardening.** Both workflows set `permissions: contents: read` and pin every action to a full commit SHA (with the version in a comment; `.github/dependabot.yml` keeps them current). `CLOUDFLARE_API_TOKEN` is passed only to the wrangler steps of the deploy job. That job installs with `pnpm install --ignore-scripts` and ships the gate's build instead of building, so neither a dependency lifecycle script nor build code (Vite plugins, the Svelte compiler) runs in a job that holds the token. The deploy job always runs on a GitHub-hosted runner.

### Pre-reqs

**Secrets** (repo or org → Settings → Secrets):

- `CLOUDFLARE_API_TOKEN` — scopes: Workers Scripts Edit, D1 Edit, KV Edit, R2 Edit, Zone DNS Read
- `CLOUDFLARE_ACCOUNT_ID`

**Variables** (repo → Settings → Variables → Actions) — optional but recommended:

- `STAGING_PUBLIC_URL` (e.g. `https://staging-www.example.com`)
- `PRODUCTION_PUBLIC_URL` (e.g. `https://www.example.com`)

Without these, smoke-test emits a warning and exits 0 (so the pipeline still goes green on fresh forks before DNS is wired).

### Self-hosted runner (optional)

By default every job runs on GitHub-hosted `ubuntu-latest`. A private site repository can move its heavy jobs to its own self-hosted runner, for example a Mac on the team's network:

| Job                                                         | Runner                            |
| ----------------------------------------------------------- | --------------------------------- |
| `ci.yml` → check                                            | picked                            |
| `deploy.yml` → gate                                         | picked                            |
| `khaopad-update.yml` → verify                               | picked                            |
| deploy, merge-update, push, staging (hold secrets)          | always GitHub-hosted              |
| Pick runner, resolve-ref, resolve-env, smoke-test, validate | always GitHub-hosted (small jobs) |

"Picked" means the result of `.github/workflows/pick-runner.yml`, which reads:

- **Variable `CI_RUNS_ON`** (repo or org → Settings → Secrets and variables → Actions → Variables): the `runs-on` labels as JSON, e.g. `["self-hosted","mac"]`. Unset means GitHub-hosted. A repo variable overrides an org one.
- **Secret `RUNNER_STATUS_TOKEN`** (optional, repo or org): a fine-grained personal access token whose resource owner is the organization, with **Organization permissions → Self-hosted runners: Read-only** (for runners registered on one repo instead: **Repository permissions → Administration: Read-only** on that repo). The built-in `GITHUB_TOKEN` cannot list runners. With it, Pick runner checks that a runner with all of those labels is online and falls back to `ubuntu-latest` if none is. Without it, jobs go to the labels unchecked and wait if the runner is off. If the token expires, Pick runner warns and uses GitHub-hosted. It is only passed to the Pick runner job.

Pick runner always chooses `ubuntu-latest`, whatever `CI_RUNS_ON` says, when the repository is **public** or the run is a **pull request from a fork**. Anyone can open a pull request on a public repository, and code on a self-hosted runner can leave things behind for later jobs.

What changes on a self-hosted runner, and how the workflows handle it:

- The machine and its workspace persist between jobs, and between repositories that share the runner. A dependency install script could leave a file, a modified tool or a background process behind. So no job that holds `CLOUDFLARE_API_TOKEN`, `RUNNER_STATUS_TOKEN` or a write-scoped `GITHUB_TOKEN` runs there: they stay on fresh GitHub-hosted VMs.
- Picked jobs check out with `persist-credentials: false` (no token left in `.git/config`), have no secrets in their environment, and finish with `git clean -ffdx`, which removes `node_modules` and build output. `actions/checkout` cleans the workspace again at the start of the next job.
- The self-hosted runner builds the code that the deploy job ships. Treat it as part of production: dedicated user without admin rights, no personal credentials in its home directory, and only private repositories of your organization allowed in its runner group.
- The setup-node pnpm cache is keyed by OS, so a GitHub-hosted job never restores a cache that a macOS runner saved.

The runner needs Node 22 and pnpm (the workflows install both with `actions/setup-node` and `pnpm/action-setup`), git, and bash. The scripts the picked jobs run are portable to macOS (`/bin/bash` 3.2, BSD tools). The build step sets `NODE_OPTIONS=--max-old-space-size=6144`, so give the runner at least 16 GB of RAM. If a picked runner goes offline after Pick runner chose it, that run waits in the queue: cancel it and use **Re-run all jobs** so Pick runner checks again.

### Updater push App (optional)

One-click update ([UPDATING.md](UPDATING.md)) pushes the update branch and merges its pull request with the workflow's `GITHUB_TOKEN`, which GitHub never allows to change `.github/workflows/`. So by default a release that changes a workflow file stops with "Needs a developer". An organisation can create one GitHub App that lets those releases through; full steps and the trigger table are in [UPDATING.md, step 6](UPDATING.md#6-optional-the-push-app-for-releases-that-change-workflow-files).

1. Organisation → Settings → Developer settings → GitHub Apps → **New GitHub App**. Webhook: untick **Active**. Installable: **Only on this account**.
2. Repository permissions: **Contents: Read and write**, **Pull requests: Read and write**, **Workflows: Read and write**, **Metadata: Read-only**. Nothing else; no organisation or account permissions; no events.
3. Generate a private key. **Install App** on **Only select repositories**: the site repositories.
4. Organisation → Settings → Secrets and variables → Actions:
   - variable `KHAOPAD_UPDATER_PUSH_APP_ID` = the App ID (or Client ID);
   - secret `KHAOPAD_UPDATER_PUSH_APP_PRIVATE_KEY` = the `.pem` content.

   Limit both to the site repositories. A repository-level variable or secret of the same name overrides the organisation one.

5. Delete the downloaded `.pem`.

With both set, the `push` job of `khaopad-update.yml` and the `merge-update` job of `deploy.yml` mint an installation token with `actions/create-github-app-token`, scoped to the current repository and to contents, pull-requests and workflows write. With either missing, they use `GITHUB_TOKEN` as before.

Security: the key is organisation-wide (it can mint tokens for every repository the App is installed on, and workflow files run with that repository's secrets), so keep the installation and the secret's repository access to the site repositories only. It is read only by those two jobs, which always run on fresh GitHub-hosted VMs, never on a self-hosted runner, and run no dependency code. Tokens expire within an hour and are revoked when the job ends.

Triggers: unlike `GITHUB_TOKEN`, an App-token push starts workflows. The update branch push runs `ci.yml` once on the pull request; the merge into `main` carries `[skip ci]` so nothing redeploys the build that Publish just shipped. `khaopad-update.yml` and `deploy.yml` are dispatch-only, so nothing loops.

### Promotion flow

```
PR merged into main
     ↓
gate passes  →  deploy to staging  →  smoke-test staging
     ↓
manual QA on staging-*.example.com
     ↓
tag release:  git tag v1.2.0 && git push origin v1.2.0
     ↓
gate passes  →  (optional reviewer approval)  →  deploy to production  →  smoke-test prod
```

Need to roll back? Re-run the last good tag's deploy run in the Actions UI, or push a new tag pointing at the previous commit. D1 migrations are forward-only — down-migrations aren't generated, so plan schema changes to be additive where possible.

## First-deploy checklist

Shown in the README but worth repeating:

- [ ] `pnpm setup` ran and `wrangler.toml` has real `database_id` + KV `id`
- [ ] `BETTER_AUTH_SECRET` set via `wrangler secret put`
- [ ] `PUBLIC_SITE_URL`, `CMS_SITE_URL`, `BETTER_AUTH_URL` updated in `[vars]`
- [ ] `routes` block in `wrangler.toml` uncommented with real domain + zone
- [ ] Both subdomains point to the Worker in Cloudflare DNS
- [ ] GitHub org/repo has `CLOUDFLARE_API_TOKEN` + `CLOUDFLARE_ACCOUNT_ID`
- [ ] `pnpm build` passes locally
- [ ] Migrations applied remote (CI will, or run `pnpm db:migrate:remote:production` manually)
- [ ] Every `[env.*]` block you deploy has its own `[[env.<name>.unsafe.bindings]]` entry for `AUTH_RATE_LIMITER` — `unsafe` bindings are not inherited from the top level. Check with `npx wrangler deploy --dry-run --env <name>` (look for `ratelimit: AUTH_RATE_LIMITER`)

After first deploy: visit `https://your-domain.com/admin` → see the "No admin exists yet" banner → `/admin/signup` → bootstrap the first super_admin. Do this right away: until a super_admin exists, the bootstrap page is open to anyone. Everyone else joins through an invitation from `/admin/users`; there is no public sign-up.

## Admin language (optional)

The admin's language is separate from the storefront's. One optional plain var (`wrangler.toml` `[vars]`) sets it for people who have not chosen one:

| Var                    | Default | Effect                                                                                                                                                                 |
| ---------------------- | ------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ADMIN_DEFAULT_LOCALE` | `th`    | Admin language when the user has no saved preference (Admin → Profile), no `KP_ADMIN_LOCALE` cookie, and a browser language the admin does not offer. Example: `"en"`. |

The admin offers only locales whose admin strings are at least 98% translated, so a value outside that set is ignored and `DEFAULT_LOCALE` applies. The full order is in [I18N.md](./I18N.md#locale-resolution-priority). Migration `0074_admin_locale` adds the `users.admin_locale` column that stores each user's choice; apply it with the usual `db:migrate:remote:*` step.

## Media on a shared CDN bucket (optional)

By default media lives at `media/<id>/<file>` in the `MEDIA_BUCKET` R2 bucket and is served through `/api/media/<id>`. Two optional plain vars (`wrangler.toml` `[vars]`) change that for sites that keep media in a shared bucket with a custom domain:

| Var                     | Effect                                                                                                                                            |
| ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| `MEDIA_KEY_PREFIX`      | Prepended to **new** R2 keys: `${prefix}media/<id>/<file>`. Exactly one `/` separates prefix and `media/`. Default empty = today's keys.          |
| `MEDIA_PUBLIC_BASE_URL` | Absolute URL of the bucket's custom domain. `/api/media/<id>` 302-redirects to `${MEDIA_PUBLIC_BASE_URL}/${r2Key}`. Trailing slashes are trimmed. |

Example: `MEDIA_PUBLIC_BASE_URL=https://cdn.example.com` + `MEDIA_KEY_PREFIX=website/` serves a new upload at `https://cdn.example.com/website/media/<id>/<file>`.

Both are unset by default and behaviour is then unchanged. Existing media rows keep working: serve and delete always use the `r2_key` stored on the row, never a recomputed key, so changing the prefix later does not orphan old files. `/api/media/<id>` keeps working regardless, so old links never break.

## Resized shop images (optional)

Product cards, the product page and cart thumbnails can serve resized images through Cloudflare's URL transformations (`/cdn-cgi/image/width=…,format=auto/…`), so a phone downloads a 320 px tile instead of the original upload.

This needs Image Transformations enabled for the zone (Cloudflare dashboard → Images → Transformations). Those URLs fail on a zone without it, so resizing is off by default. Turn it on per environment with a variable:

```toml
[env.production.vars]
IMAGE_TRANSFORMS = "true"
```

Without it, the original image is served, still with width/height, `sizes`, lazy loading, and a high fetch priority on the product-page hero.

## Transfer-slip verification (optional)

Orders paid by direct PromptPay transfer can carry the customer's transfer slip. A slip service looks the transfer up with the banks; Khao Pad then checks the amount (it must equal the order total), the receiving PromptPay account, the date, and that the slip was never used before. Settings live under **Shop → Payments**; slips waiting for staff are under **Shop → Slip review**.

Credentials are secrets, set like any other (`wrangler secret put … --env <env>`, or **Admin → Credentials**, which stores them encrypted). Never put them in `[vars]`.

| Secret                  | Value                                                              |
| ----------------------- | ------------------------------------------------------------------ |
| `SLIP_VERIFY_PROVIDER`  | `easyslip`, `thunder` or `slipok`                                  |
| `SLIP_VERIFY_API_KEY`   | The service's API key. Server-side only; each check may be billed. |
| `SLIP_VERIFY_BRANCH_ID` | SlipOK only: the branch ID from the SlipOK API URL.                |

Without a provider every slip waits for staff review. A provider outage, quota error or timeout (8 s) never rejects a payment: the slip goes to the queue. The provider is called with its own duplicate memory switched off; reuse is blocked by Khao Pad's unique index on the slip's transaction reference.

A payment is recorded automatically only when **Record the payment automatically** is on and the provider confirmed the exact total, the shop's account and the date. Everything else (short or over amount, another account, an old slip, no readable QR) waits for staff. Approving records the order total through the same path as **Record payment**, once per slip.

**Slip images are personal data** (payer name, bank, account). They are stored privately:

- With a `SLIP_BUCKET` R2 binding, slips go there. Recommended, and **required when `MEDIA_PUBLIC_BASE_URL` is set**: a public custom domain would serve every key in the media bucket, so slip uploads stay off until a private bucket is bound.
- Without one (and no public media domain), slips go to `MEDIA_BUCKET` under `private/slips/<order>/<check>`. Media is then reachable only through `/api/media/<id>`, which serves registered media rows, never arbitrary keys.

```toml
[[env.production.r2_buckets]]
binding = "SLIP_BUCKET"
bucket_name = "khaopad-slips"   # no public access, no custom domain
```

**Customer uploads.** With **Customers can send slips** on, the order page of a pending direct-PromptPay order shows the QR, the amount, the time left on the stock hold and a slip upload. Access follows the order page (the buyer, the order email, or the browser that placed it). Limits: JPEG, PNG or WebP, at most 5 MB (checked from the file's bytes); 10 uploads per hour per IP and 6 per hour per order (`SHOP_RATE_LIMITS=off` disables them). The browser reads the slip's QR (BarcodeDetector, else a small decoder loaded on demand) and re-encodes the photo as a JPEG at most 1600 px wide, which strips location data. Neither step is trusted: a slip without a readable QR still uploads and waits for staff. Customers see only "checking", "already used", "not accepted" (with the shop's message) or paid, never the provider's findings.

Images are served only to admins, with `Cache-Control: private, no-store`. They are deleted after the retention period (default 365 days, 30–1825) by the shop cron sweep, so schedule `/api/shop/cron/sweep` (see `CRON_SECRET` below). Staff can also delete one image at once from the review queue (for a deletion request). The check row stays after deletion, so the transaction reference keeps blocking reuse. The provider's raw answer is never stored.

## Cash on delivery (optional)

**Shop → Payments → Cash on delivery**: switch it on, set an optional fee (added to the delivery charge, taxed like shipping, shown to the customer), an optional highest order total (fee included), and the shipping zones where it is offered (none ticked = every zone). Only carts with goods that ship can use it.

A COD order is placed `pending`. It can be fulfilled and delivered while unpaid (no other unpaid order can). Its stock stays held for 45 days and the pending-order expiry sweep never cancels it. When the courier pays you:

- staff open the order and use **Record payment → Cash on delivery collected** (exact total), or
- your back office calls `POST /api/v1/admin/orders/{id}/payments` with a key holding `payments:write` (see `docs/admin-api.md`). That scope is never granted by default; create a dedicated key.

A refused parcel: **Parcel refused or not collected** on the order cancels it and puts the held stock back. Refunds of COD orders are recorded offline (money goes back outside Khao Pad).

## Pay links

On an order still awaiting payment, **Copy pay link** (admin) copies the customer's order page with a signed `access` parameter. Opened before the order is paid, it lets the customer pay or upload a slip without typing their email; the browser is remembered and the parameter leaves the address bar. Once the order is paid the link proves nothing (the customer uses the receipt link or their email). The token is signed with the same secret as the "placed in this browser" cookie (`BETTER_AUTH_SECRET`) but is a different value from the cookie's proof, so an old link cannot be turned into the cookie after payment. Rotating that secret invalidates every pay link already sent. Each link made is audit-logged.

## Monitoring

- **Health probe:** `GET /api/health` reports D1, R2 and KV reachability as JSON and always answers 200 (a broken binding shows as `ok: false` in the body). Point uptime monitors that only read the status code at `/api/health?strict=1`, which answers 503 when any binding check fails. The body also names the site type for fleet monitoring: `plugins` lists the optional plugins switched on in Settings → Features (slugs only, e.g. `["shop"]`) and `features.shop` is `true` on a site whose storefront shop is on. Both are additive; existing fields are unchanged.
- **Logs:** `wrangler.toml` enables Workers Logs (`[observability]`), so request logs and `console` output are searchable in the Cloudflare dashboard under Workers → Logs. Lower `head_sampling_rate` to keep a fraction of requests on busy sites.

## Environments (prod/staging/dev)

Cloudflare Workers supports `[env.staging]` / `[env.production]` blocks in `wrangler.toml`, and Khao Pad now ships with both. Each env gets its own D1 database, R2 bucket, and KV namespace — **never share state across envs** or a destructive migration run against staging will wipe prod.

### Provisioning a new env

Everything under `[env.staging]` / `[env.production]` defaults to placeholder IDs (`STAGING_DB_ID`, `PRODUCTION_DB_ID`, etc). To fill them in:

```bash
# 1. Create the resources for that env
wrangler d1 create khaopad-db-staging
wrangler r2 bucket create khaopad-media-staging
wrangler kv namespace create khaopad-staging-cache

# 2. Paste the returned IDs into the matching [env.staging.*] blocks
# 3. Apply migrations once to seed the schema (= pnpm db:migrate:remote:staging)
wrangler d1 migrations apply khaopad-db-staging --remote --env staging

# 4. Push secrets for that env
wrangler secret put BETTER_AUTH_SECRET --env staging
```

Repeat with `--env production` for prod. The top-level config in `wrangler.toml` (with `LOCAL_DB_ID` / `LOCAL_KV_ID`) is only used by `pnpm dev` and `pnpm wrangler:dev` locally — CI always deploys through a named env.

### Deploy and migration scripts

Every remote script names its environment. A bare `wrangler deploy` or `wrangler d1 migrations apply <db> --remote` (no `--env`) targets the top-level, local-only config, so the unsuffixed scripts refuse to run and print the alternatives:

| Script                                  | Runs                                                                     |
| --------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm run deploy:staging`               | `pnpm build && wrangler deploy --env staging`                            |
| `pnpm run deploy:production`            | `pnpm build && wrangler deploy --env production`                         |
| `pnpm run db:migrate:remote:staging`    | `wrangler d1 migrations apply khaopad-db-staging --remote --env staging` |
| `pnpm run db:migrate:remote:production` | `wrangler d1 migrations apply khaopad-db --remote --env production`      |
| `pnpm run deploy`, `db:migrate:remote`  | refuse, and list the two above                                           |

If you rename the databases in `wrangler.toml`, update the two migration scripts to match.

### Seeding a remote database

`pnpm db:seed` writes sample content to the **local** D1. Remote seeding is refused unless you pass both `--remote` and `--allow-remote` and name the database: `D1_DB_NAME=<db> pnpm db:seed -- --remote --allow-remote`. Use it for staging or demo databases only. The sample user is a passwordless `author`, never a `super_admin`, so `/admin/signup` stays open for the first real account. `pnpm db:seed:demo-user --remote` likewise refuses the README's published demo password; set `DEMO_PASSWORD` for a remote demo account.

### Scheduled endpoints (`CRON_SECRET`)

`/api/shop/cron/sweep` (reservation and abandoned-cart sweep, optional since checkout sweeps opportunistically), `/api/webhooks/cron/retry` (webhook retries, see below) and `/api/telemetry/cron` (opt-in weekly ping) are HTTP endpoints guarded by `CRON_SECRET`. That value is a **secret**: set it with `openssl rand -hex 32 | wrangler secret put CRON_SECRET --env <env>` (or in `.dev.vars` locally), never in `[vars]`.

The Worker built by adapter-cloudflare has no `scheduled` handler, so a `[triggers]` block in `wrangler.toml` does not call these endpoints. Use an external scheduler (a small separate Worker with a cron trigger, a GitHub Actions `schedule:` workflow, an uptime monitor) that sends the secret in the `X-Cron-Secret` header:

```bash
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://example.com/api/shop/cron/sweep
```

### Marketing pixels and server-side conversions (optional)

Pixel **ids** are site settings (`/admin/settings/pixels`): GA4 measurement id, Meta Pixel id, TikTok Pixel code, LINE Tag id. They load in the browser only after the visitor consents (GA4 after analytics consent, the ad tags after marketing consent); the CSP allows each origin only when its id is set.

Paid orders are also sent server-side with the same event id as the browser pixel (`purchase-<order number>`), so platforms count them once. Each destination needs its API token as a **Worker secret** (never `[vars]`):

| Secret                | Destination                                                                        |
| --------------------- | ---------------------------------------------------------------------------------- |
| `META_CAPI_TOKEN`     | Meta Conversions API (Events Manager → Settings → Generate access token)           |
| `TIKTOK_EVENTS_TOKEN` | TikTok Events API (Events Manager → pixel → Settings → Generate access token)      |
| `GA4_API_SECRET`      | GA4 Measurement Protocol (Admin → Data streams → Measurement Protocol API secrets) |

```sh
wrangler secret put META_CAPI_TOKEN --env production
wrangler secret put TIKTOK_EVENTS_TOKEN --env production
wrangler secret put GA4_API_SECRET --env production
```

Optional `[vars]`: `META_TEST_EVENT_CODE` (Meta "Test events" while setting up; remove afterwards) and `META_GRAPH_VERSION` (default `v27.0`). A destination without its secret sends nothing server-side.

Consent rules: an order is queued (`conversion_outbox`, migration 0056) only when the buyer had analytics or marketing consent at checkout. GA4 needs analytics and receives no personal data; Meta and TikTok need marketing and then receive the SHA-256 of the normalised email and phone, the pixel cookies, IP and user agent. Sending never blocks payment confirmation: it runs in the background after a payment webhook settles the order, when the buyer opens the order page, and from `/api/shop/cron/sweep` (retries with backoff, up to 6 attempts). Delivery status is on the pixels settings page.

LINE Tag is browser-only for now: the LINE Conversion API endpoint was not verified for this release. Verify the TikTok and Meta payloads in each platform's test tool before relying on them.

### IndexNow (optional)

Set `INDEXNOW_KEY` in the environment's `[vars]` (8–128 characters of `a-z A-Z 0-9 -`; not a secret, it is served at `/indexnow-key.txt`) and call the sweep from the same scheduler every 10 to 60 minutes:

```bash
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://example.com/api/seo/cron/indexnow
```

Each run submits every live article, page, product and collection whose `updated_at` changed since the previous successful run (the first run looks back 24 hours), one URL per locale that has the content, up to 10,000 URLs. It covers every way content changes (admin, API, imports, scheduled publishing). Without the key the endpoint does nothing.

### Webhook delivery and retries

Each event sent to a webhook is one row in `webhook_deliveries`, with a status of `pending`, `succeeded`, `failed` or `dead`. The first attempt runs when the event fires. A retryable failure (no answer, timeout, 408, 425, 429 or 5xx) is retried 1 min, 5 min, 30 min, 2 h and 12 h later, each with ±20% jitter, and a `Retry-After` header can push a retry later (up to 24 h). After the sixth attempt fails, the delivery is `dead`. Any other answer (a 3xx, most 4xx, or a URL that no longer passes validation) marks it `failed` with no retry. `/admin/webhooks` lists recent deliveries; admins can **Retry now** a failed or dead one (fresh retry budget, same event) or **Redeliver** a succeeded one.

Retries are run by `/api/webhooks/cron/retry`. Call it every minute or every few minutes from the same external scheduler:

```bash
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://example.com/api/webhooks/cron/retry
```

Each call attempts up to 25 due deliveries and deletes up to 500 finished (`succeeded`, `failed`, `dead`) rows older than 30 days. The same call also runs up to 10 due connector sync jobs (Settings → Apps & channels; see `docs/connectors.md`), so installed connectors need no separate scheduler. Without a scheduler, every new event also retries up to three due deliveries, so retries still happen while the site is busy, just later.

Receivers get these headers on every attempt: `X-Khaopad-Event` (event name), `X-Khaopad-Event-Id` (the same on every retry and redelivery of an event: dedupe on it), `X-Khaopad-Delivery` (new for each attempt), `X-Khaopad-Attempt`, `Khaopad-Signature` and `X-Khaopad-Signature`. Verify `Khaopad-Signature`: `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">` keyed with the webhook's current secret (UTF-8), signed fresh on every attempt; reject a `t` more than 5 minutes from your clock so captured requests cannot be replayed. `X-Khaopad-Signature` (`sha256=` HMAC of the raw body alone, no timestamp) is kept for older receivers and will be removed in a future major version. The body, `{ eventId, event, deliveredAt, data }`, is the same on every attempt; `deliveredAt` is when the event fired. Delivery is at least once: answer 2xx only after the event is stored, and ignore an `eventId` you have already handled.

### Security headers on static assets

Files served straight from Workers Assets (`/_app/*`, `/favicon.png`, anything in `static/`) never reach the Worker, so `hooks.server.ts` cannot add headers to them. `_headers` (in the project root; adapter-cloudflare 6 no longer accepts `static/_headers`) sets `X-Content-Type-Options`, `X-Frame-Options` and `Referrer-Policy` on them; adapter-cloudflare copies it into the build output and appends its own `/_app/*` cache rules. HSTS is left to the zone setting (Cloudflare → SSL/TLS → Edge Certificates), which also covers Worker responses.

---

_Last touched: 2026-04-18 · Files: `wrangler.toml`, `.github/workflows/deploy.yml`, `src/lib/server/config/platform-status.ts`, `src/hooks.server.ts`, `scripts/setup.ts`._
