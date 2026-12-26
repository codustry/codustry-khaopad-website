# Connectors

Connectors link Khao Pad to other systems: a POS, an accounting
package, a marketplace import. Admins manage them under **Settings →
Apps & channels**.

A connector has two parts:

- a **manifest** in code (`defineConnector`), which says what it can do
  and how to run its jobs;
- a **`connectors` row** per install, which holds the install's state:
  status, enabled capabilities, config, poll cursor, last run and last
  error. Secret values never live in that row. A manifest stores them in
  the encrypted secrets registry and lists their names in `secret_refs`.

Integrations that only need to read or write Khao Pad data can skip the
framework and use the [Admin API](admin-api.md) with a scoped key plus
[webhooks](DEPLOYMENT.md).

## Writing a connector

```ts
// src/lib/server/connectors/builtin.ts (or a plugin)
import {
  defineConnector,
  registerConnector,
  JobError,
} from "$lib/server/connectors";

export const exampleConnector = defineConnector({
  id: "example", // stored as connectors.kind
  name: { en: "Example", th: "ตัวอย่าง" },
  description: {
    en: "Imports orders from Example.",
    th: "นำเข้าออเดอร์จาก Example",
  },
  capabilities: ["orders.import"], // orders.import | orders.export | products.sync | inventory.sync | accounting.post
  auth: "api_token", // pairing_code | oauth | api_token
  singleton: true, // at most one live install
  jobs: {
    "orders.pull": async (ctx, payload) => {
      const res = await fetch(
        "https://api.example.com/orders?since=" + (ctx.connector.cursor ?? ""),
      );
      if (res.status === 429) {
        throw new JobError(
          "rate limited",
          true,
          Number(res.headers.get("retry-after")) * 1000,
        );
      }
      if (res.status === 401) throw new JobError("credentials rejected", false);
      // … save at most 100 orders, then:
      await ctx.log({
        direction: "inbound",
        action: "orders.pull",
        result: "applied",
        detail: "12 orders",
      });
      return { summary: { imported: 12 }, cursor: "next-cursor" };
    },
  },
  syncNowJob: "orders.pull", // what the "Sync now" button queues
  onDisconnect: async (ctx) => {
    // revoke keys, wipe secrets, drop webhook subscriptions
  },
});

registerConnector(exampleConnector);
```

The handler context has `env`, `db`, `content`, the parsed `connector`
row, and `log()`, which appends a row to the activity log (`sync_log`,
with `source` set to the connector id).

## Sync jobs

Work runs through the durable `sync_jobs` queue:

- `enqueueJob(db, { connectorId, kind, payload, dedupeKey?, runAt? })`.
  While a job with the same `dedupeKey` is queued or running, enqueueing
  it again returns the existing job.
- A job carries at most **100 items** (`payload.items`).
  `enqueueChunked` splits a bigger list.
- The cron endpoint `/api/webhooks/cron/retry` drains the queue: up to
  10 jobs per call, one at a time, within a 20-second budget. Only
  connectors with status `active` run; a paused connector's jobs wait.
- **Retries** follow the webhook delivery schedule: 1 min, 5 min,
  30 min, 2 h, 12 h (±20% jitter), then `dead`. A `JobError` with
  `retryable: false` fails at once. `retryAfterMs` pushes the next
  attempt out (capped at 24 h). Any other exception is retried.
- **Cursor after commit.** A handler returns `cursor`. It is saved only
  when the handler returns, so a failed page never moves it. Poll with
  some overlap and dedupe by external id.
- **Leases.** A claimed job is reserved for 5 minutes. If its runner
  dies, the next cron call after the lease runs it again, so handlers
  must be idempotent. Key writes on the external id.
- Succeeded and dismissed jobs are deleted after 30 days. Failed and
  dead jobs stay until someone retries or dismisses them.

## Admin screens

- **Apps & channels** (`/admin/settings/apps`): a card per manifest with
  status, last activity and 24-hour error count, plus links to API keys
  and Webhooks.
- **Connector page**: status, capabilities (switch off what you don't
  want), Sync now, Pause/Resume, and Disconnect (super admins only, with
  a confirmation). Disconnect runs `onDisconnect`, cancels queued jobs
  and marks the install `disconnected`.
- **Activity**: failed jobs with **Retry** (runs it again now, with fresh
  attempts) and **Dismiss**, recent jobs, and the activity log with an
  errors-only filter.

Admins can view and run connectors; only a super admin can disconnect.
Connect, disconnect, pause, resume, capability changes, retry and
dismiss are all written to the audit log (`connector.*`).

## Connector webhooks

A connector can own a webhook subscription (`webhooks.connector_id`)
with `format: "event_v1"`: the thin, versioned body
`{ id, type, created_at, api_version, data }`, where `data` holds ids
and states only (receivers fetch the full record from the Admin API).
`id` equals the `X-Khaopad-Event-Id` header. Events whose payload names
the connector as `origin_connector` are never delivered to that
connector's subscription. Disconnecting deletes the subscription.

## Pairing codes

A manifest with `auth: "pairing_code"` and `createPairing` gets a
**Connect** button (super admins). The code is returned once in the
action result and never stored. The remote side then calls
`/api/v1/admin/connectors/{id}/activate`, `/deactivate` and `/health`
with the key from the code (`connectors:self`: a key can only act on the
connector it was issued for). See `docs/tonbab-sync.md` for the Tonbab
flow.

## Product sync (Tonbab)

Tonbab and Khao Pad keep products in step with **field-level
ownership**: each field has exactly one owner, and changes only flow from
that owner to the other side. Tonbab owns SKU, barcode, variants, weight,
cost, brand, stock, and (by default) the regular price. Khao Pad owns
web content, SEO, images, collections, publish status, compare-at
prices and promotions. While Tonbab owns the price, a compare-at price
alone does not lower what the customer pays: run sales on synced
products with a promotion or automatic discount (or set the price owner
to Khao Pad). Tonbab pushes signed full snapshots to `POST /api/connectors/tonbab/products`.
Khao Pad applies only the fields Tonbab owns, and creates new products as
drafts. The contract is in `contracts/connectors/product-sync.md`.

## Code

| File                                     | What it holds                                                    |
| ---------------------------------------- | ---------------------------------------------------------------- |
| `src/lib/server/connectors/manifest.ts`  | `defineConnector`, the registry, `JobError`, types               |
| `src/lib/server/connectors/service.ts`   | installs: create, patch, capabilities, pause, disconnect, health |
| `src/lib/server/connectors/jobs.ts`      | queue: enqueue, claim, run, drain, retry, dismiss                |
| `src/lib/server/connectors/builtin.ts`   | connectors that ship with Khao Pad                               |
| `src/routes/(admin)/admin/settings/apps` | the admin screens                                                |
