# Tonbab commerce sync — Khao Pad half (#160 Phase E-1)

Khao Pad ↔ Tonbab POS order sync. This document covers the **inbound**
half that ships in E-1: Tonbab pushes its POS orders and order
transitions into Khao Pad. Outbound (Khao Pad → Tonbab catalog/stock
calls, authenticated with `TONBAB_API_KEY`) is a later phase; the key is
stored now so pairing is a one-time ceremony.

## Pairing with a code (recommended)

Settings → Apps & channels → Tonbab → **Connect** (super admin) creates
everything in one step and shows a single pairing code,
`KPPAIR1.<base64url JSON>`, once:

- a pending connector;
- an API key with `orders:read`, `products:read`, `inventory:read`,
  `inventory:write`, `customers:read`, `fulfillments:write`,
  `discounts:read` and `discounts:write` (Tonbab is the promotion master
  and pushes promotions and personal codes; see
  [`contracts/connectors/promotions.md`](../contracts/connectors/promotions.md)).
  A pairing made before the discount scopes existed gets them from
  **Grant discount access** on the Tonbab page (super admin, audited).
  The key expires in **30 minutes** unless activated, and a call with an
  expired, unactivated key gets 401 `pairing_expired`. It never carries
  `payments:write` (recording cash-on-delivery collections marks orders
  paid): a shop that wants Tonbab to record them creates a separate key
  with that scope under **Admin → API keys**;
- a webhook subscription in the thin `event_v1` format (order,
  inventory, product and `discount.*` events), signed with the
  code's `webhook_secret` (`Khaopad-Signature`, v2). It stays disabled
  until activation;
- the `inbound_secret` (stored as `TONBAB_INBOUND_SECRET`), which Tonbab
  uses to sign POS pushes with `Tonbab-Signature`.

Tonbab pastes the code and calls
`POST /api/v1/admin/connectors/{connector_id}/activate` with the key and
`{ "webhook_url": "https://…", "tonbab": { … } }`. Khao Pad checks the
URL (https, public host, at most 2 KB), clears the key's expiry, enables
the subscription, marks the connector active and sends a signed `ping`.
`/deactivate` (Tonbab turned it off; shown as paused) and `/health` take
the same key.

Cross-channel single-use codes (`redemption_scope: "global"`): when
Tonbab's `activate` carries `tonbab.promotions_api { base_url, token }`,
checkout reserves such a code at Tonbab before the order is written,
commits it when the order is paid and releases it on cancel or expiry
(connector sync jobs, retried). Tonbab unreachable means the code is
refused ("can't verify this code right now"); codes for this channel
only keep working. Details: promotions.md §7.

**Generate a new code** revokes the previous key, subscription and
inbound secret at once. **Disconnect** does the same for an active
connection and cancels queued work. Every step is in the audit log.

While Tonbab is connected with "Keeps stock counts in step" on, **Tonbab
owns stock** for every variant with a SKU. The product screen shows
"Managed in Tonbab" instead of the adjust form, and stock writes from any
other API key get 409 `conflict` (`details.stock_owner: "tonbab"`).
Switching that capability off hands stock back to Khao Pad.

**No echo:** events Tonbab caused (its stock writes, fulfilments, POS
pushes) carry `origin_connector` and are never delivered to Tonbab's own
subscription. POS orders never emit `order.created`.

The manual pairing below still works for installs that paste the secrets
by hand.

## Pairing by hand (Beam model)

Tonbab mints **all** credentials; Khao Pad only stores them. Inbound
traffic is HMAC-signed like Beam's payment webhooks — **not**
API-key-authenticated.

On the Tonbab side:

1. Settings → Khao Pad sync → start pairing.
2. Tonbab mints two credentials:
   - an **API key** — for future Khao Pad → Tonbab calls (store-only
     today),
   - a **webhook secret** — signs every Tonbab → Khao Pad push.
3. Enter the Khao Pad inbound endpoint URL (shown on
   `/admin/settings/connections`):
   `https://<your-domain>/api/sync/tonbab`

On the Khao Pad side:

1. As a **super admin**, open `/admin/settings/secrets` and paste both
   values into the **Tonbab sync** group (`TONBAB_API_KEY`,
   `TONBAB_WEBHOOK_SECRET`). Stored encrypted; effective on the next
   request — no redeploy.
2. `/admin/settings/connections` (admin+) shows pairing status, the
   endpoint URL, and the latest sync activity.

Until `TONBAB_INBOUND_SECRET` or `TONBAB_WEBHOOK_SECRET` is stored, the
endpoint answers **503 `SYNC_NOT_CONFIGURED`**.

**Moving to signature v2.** `TONBAB_INBOUND_SECRET` (same **Tonbab
sync** group) keys the timestamped `Tonbab-Signature` header described
below. While only `TONBAB_WEBHOOK_SECRET` is stored, it keys v2 as well
(raw string, UTF-8), so a sender can switch headers before re-pairing.
Once `TONBAB_WEBHOOK_SECRET` is removed, legacy `X-Tonbab-Signature`
pushes are refused with **401 `SIGNATURE_V2_REQUIRED`**.

## Signature computation

### Preferred: `Tonbab-Signature` (v2, timestamped)

```
Tonbab-Signature: t=<unix seconds>,v1=<hex HMAC-SHA256(secret, "<t>.<raw body>")>
```

- Key material: the webhook secret's **UTF-8 bytes**, exactly as
  stored (no base64 decoding). This is the same scheme Tonbab already
  uses for its own outbound webhooks.
- Message: the decimal timestamp, a literal `.`, then the raw request
  body bytes exactly as sent.
- Digest: lowercase hex. Several `v1=` entries may be sent during a
  secret rotation; one match is enough.
- Khao Pad rejects a timestamp more than **5 minutes** from its own
  clock (`STALE_SIGNATURE`), so a captured request cannot be replayed
  later. Keep the sender's clock in sync (NTP).
- When this header is present it is authoritative: a bad or stale v2
  signature is rejected even if a valid legacy header is also sent.

Example (Node):

```js
import { createHmac } from "node:crypto";

const secret = process.env.TONBAB_WEBHOOK_SECRET; // exactly as minted
const body = JSON.stringify(payload); // send THESE exact bytes
const t = Math.floor(Date.now() / 1000);
const v1 = createHmac("sha256", secret).update(`${t}.${body}`).digest("hex");

await fetch("https://shop.example.com/api/sync/tonbab", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "tonbab-signature": `t=${t},v1=${v1}`,
  },
  body,
});
```

### Legacy: `X-Tonbab-Signature` (v1, deprecated)

Accepted only when `Tonbab-Signature` is absent, and logged once per
isolate as deprecated. It has no timestamp, so a captured request can
be replayed; the endpoint's idempotency on (source, external id) limits
what a replay can do, but senders should move to v2.

Legacy details (unchanged):

Header: `X-Tonbab-Signature`.

- HMAC-SHA256 over the **raw request body bytes**, exactly as sent.
- Key material: the webhook secret, **base64-decoded** to bytes. The
  secret is validated against a strict base64 shape first (base64
  alphabet, length a multiple of 4, at most two trailing `=`). If it
  does not match, Khao Pad falls back to the raw string bytes **and
  logs a warning** — `TONBAB_WEBHOOK_SECRET is not valid base64`. Note
  that `atob()` alone does not catch this: a plain-ASCII secret such as
  `mysecret123` is a valid base64 _alphabet_ string and decodes to
  garbage silently, so an operator who pasted a non-base64 value would
  otherwise see permanently failing signatures with no diagnostic. If
  you see that warning in the logs, re-paste the secret exactly as
  Tonbab minted it.
- Digest encoded as **base64** (case-sensitive; never lowercase it).
  A `sha256=` prefix is tolerated but not required.
- Khao Pad compares in constant time.

Example (Node):

```js
import { createHmac } from "node:crypto";

const secret = process.env.TONBAB_WEBHOOK_SECRET; // as minted, base64
const body = JSON.stringify(payload); // send THESE exact bytes

const signature = createHmac("sha256", Buffer.from(secret, "base64"))
  .update(body)
  .digest("base64");

await fetch("https://shop.example.com/api/sync/tonbab", {
  method: "POST",
  headers: {
    "content-type": "application/json",
    "x-tonbab-signature": signature,
  },
  body,
});
```

## Endpoint contract

`POST /api/sync/tonbab`

### Request

```json
{
  "source": "tonbab",
  "orders": [
    {
      "externalId": "TB-2026-00042",
      "action": "upsert",
      "email": null,
      "paid": true,
      "placedAt": "2026-08-12T09:30:00.000Z",
      "items": [
        {
          "sku": "TSHIRT-RED-M",
          "quantity": 2,
          "priceSatang": 45000,
          "title": "Red tee / M"
        }
      ],
      "totals": {
        "subtotalSatang": 90000,
        "shippingSatang": 0,
        "taxSatang": 6300,
        "discountSatang": 0,
        "totalSatang": 96300
      }
    },
    {
      "externalId": "TB-2026-00040",
      "action": "transition",
      "to": "refunded",
      "refund": {
        "amountSatang": 96300,
        "seq": 1,
        "reason": "Returned at counter"
      }
    },
    {
      "orderNumber": "KHP-2026-00107",
      "action": "transition",
      "to": "fulfilled"
    }
  ]
}
```

- `action: "upsert"` — a POS sale. `items[].sku` must match Khao Pad
  variant SKUs; `paid` defaults to `true`; `email` defaults to a stable
  placeholder (`pos@tonbab.sync`). All money fields (`items[].priceSatang`
  and every `totals.*Satang`) must be **non-negative integers** — floats
  or negatives fail that order.
- `action: "transition"` — `to` is one of `fulfilled`, `delivered`,
  `cancelled`, `refunded`. `refunded` requires `refund.amountSatang`
  (positive integer satang) and `refund.seq` (a per-order sequence,
  **integer ≥ 1** — `0`, negatives and non-integers are rejected per
  order). Refund deduplication is keyed on the **resolved internal
  order + seq** (internally `tonbab:<khaopadOrderId>:<seq>`).

#### Join keys (which order a transition may reach)

The order is located by `(source, externalId)` first. `orderNumber` is
a **restricted** fallback, not a general lookup:

| `to`                      | via `externalId` | via `orderNumber`                        |
| ------------------------- | ---------------- | ---------------------------------------- |
| `fulfilled` / `delivered` | allowed          | allowed **only** on a `tonbab_pos` order |
| `cancelled` / `refunded`  | allowed          | **rejected** — requires `externalId`     |

Rationale: `KHP-YYYY-NNNNN` order numbers are sequential and are a weak
secret. Without these guards a signed batch carrying a stale
order-number mapping could cancel or refund arbitrary **native web
orders** by number alone. Rejections are per-order errors:

- `'refunded' requires externalId — an order number alone cannot authorize it`
- `Order KHP-… is not a tonbab_pos order — refusing to transition it by order number`

Every transition result carries `joinKey: "external" | "orderNumber"`,
and the same marker is appended to the `sync_log` detail as
`[join:external]` / `[join:orderNumber]` so the weaker path is
auditable after the fact.

#### Batch limits

| Limit              | Value |
| ------------------ | ----- |
| orders per request | 100   |
| items per order    | 200   |

A batch over either limit is rejected **whole** with **413
`BATCH_TOO_LARGE`** before anything is written. Every order in a batch
is a run of sequential D1 round-trips, so an unbounded batch (500
orders × 20 lines ≈ 35,000 round-trips) would exhaust the Workers
CPU/subrequest budget _mid-loop_ and leave a committed prefix — the
worst possible outcome for an at-least-once sender. Split oversized
pushes and resend.

### Response

`200` unless authentication or envelope shape failed:

```json
{
  "ok": true,
  "results": [
    {
      "externalId": "TB-2026-00042",
      "action": "upsert",
      "ok": true,
      "orderId": "…",
      "orderNumber": "KHP-2026-00110",
      "replayed": false
    },
    {
      "externalId": "TB-2026-00040",
      "action": "transition:refunded",
      "ok": true,
      "orderId": "…",
      "orderNumber": "KHP-2026-00098",
      "joinKey": "external",
      "replayed": false
    },
    {
      "externalId": null,
      "action": "transition:fulfilled",
      "ok": true,
      "orderId": "…",
      "orderNumber": "KHP-2026-00107",
      "joinKey": "orderNumber"
    },
    {
      "externalId": "TB-2026-00043",
      "action": "upsert",
      "ok": false,
      "error": "Unknown SKU(s): NOPE-123"
    },
    {
      "externalId": "TB-2026-00039",
      "action": "transition:cancelled",
      "ok": true,
      "skipped": true,
      "reason": "already refunded"
    }
  ]
}
```

Failure responses:

| Status | Code                                      | Meaning                                                            |
| ------ | ----------------------------------------- | ------------------------------------------------------------------ |
| 503    | `NO_PLATFORM`                             | D1 binding unavailable                                             |
| 503    | `SYNC_NOT_CONFIGURED`                     | neither `TONBAB_INBOUND_SECRET` nor `TONBAB_WEBHOOK_SECRET` stored |
| 401    | `MISSING_SIGNATURE` / `INVALID_SIGNATURE` | HMAC absent or wrong                                               |
| 401    | `MALFORMED_SIGNATURE` / `STALE_SIGNATURE` | v2 header unparseable, or `t` more than 5 minutes off              |
| 401    | `SIGNATURE_V2_REQUIRED`                   | legacy header sent but only the inbound secret is stored           |
| 400    | `INVALID_JSON` / `MALFORMED_PAYLOAD`      | Signed but unusable envelope                                       |
| 413    | `BATCH_TOO_LARGE`                         | Over 100 orders or 200 items/order                                 |

Per-order failures (unknown SKU, order not found, invalid refund) are
`results` entries with `ok: false` — never a non-200. Tonbab should
retry only the failed items.

## Semantics

- **Totals as supplied.** Tonbab is authoritative for its own sales;
  Khao Pad never recomputes, re-taxes, or re-allocates POS totals.
  Per-line discount allocation is stored as 0 for POS orders.
- **Inventory.** A paid POS sale deducts `on_hand` directly (once —
  on first import, or on the item-repairing replay described below).
  `reserved` is untouched — POS stock never passed through the web
  shop's reserve→commit flow. Cancelling a paid POS order (via sync or
  the admin UI) restores those units to `on_hand`; it never releases
  web-customer reservations.
- **Idempotency.** Upsert replays of the same `(source, externalId)`
  return the existing order (`replayed: true`) — enforced by a partial
  UNIQUE index (migration 0030). Line items on external orders carry
  **deterministic ids** derived from `(orderId, lineIndex)`
  (`ext:<orderId>:<n>`, migration 0031), so re-sending the same
  receipt re-derives the same primary keys and can never duplicate a
  line. Refunds dedupe on `tonbab:<khaopadOrderId>:<seq>` through the
  adjustments ledger — the key uses the resolved internal order id.

- **Partial-import repair.** The order header and its line items are
  separate D1 statements, and the items insert is itself chunked (≤9
  rows), so a crash can leave a receipt with _some_ of its lines. On
  replay, Khao Pad compares the persisted line count against the
  count in the replayed payload; a shortfall of **any** size triggers
  a repair that inserts only the missing rows and then completes the
  inventory deduction. (Before v4.0.1 only a _zero_-item order was
  detected, so a 12-line receipt that died after its first 9 rows
  stayed permanently stuck at 9 lines with totals describing 12 and no
  inventory ever deducted.) Repair is claimed with a compare-and-swap
  on the order header, so two concurrent deliveries of the same push
  cannot both repair and both deduct — exactly one writer does the
  work, the other answers `replayed: true`.

- **Refund ordering.** The idempotency lookup runs **before** the
  refundable-balance check. A redelivery of an already-recorded refund
  is therefore reported as `replayed: true` (success, nothing changed),
  while a **new** refund `seq` arriving against an exhausted balance is
  a per-order **error** — `Order is already fully refunded — refund seq
N (…satang) cannot be applied`. That distinction matters: money
  Tonbab believes it returned that Khao Pad's ledger cannot account for
  must surface to an operator, not be acknowledged as success.
- **Upsert is create-only.** A replay with a CHANGED payload — an
  order that flipped `paid: false` → `paid: true`, edited lines,
  different totals — is acknowledged `replayed: true` and **ignored**:
  the first successful import is what Khao Pad keeps. Tonbab must send
  corrections as `transition` actions (cancel/refund), or as a fresh
  order under a new `externalId`. There is deliberately **no
  unpaid→paid sync transition** today — import POS orders once they
  are paid. (One exception to "ignored": if an earlier import crashed
  part-way through storing the line items, the replay repairs whichever
  rows are missing and completes the inventory deduction — using the
  replayed payload's items. See "Partial-import repair" above.)
- **LWW (last write wins).** A transition against an axis that has
  already moved past it — cancel on a refunded order, fulfil on a
  delivered one — is acknowledged as `{skipped: true, reason}`, never
  an error. Each side keeps its own view; nothing loops. LWW covers
  **state** only: an unaccounted-for refund amount is money, not state,
  and is surfaced as an error (see "Refund ordering").
- **Echo-loop guard.** Orders created by this endpoint do **not** emit
  `order.created` outbound — Tonbab already knows about its own sale.
  All other lifecycle events (`order.paid`, `order.fulfilled`,
  `order.cancelled`, `order.refunded`, …) fire normally and carry
  `channel` in the payload; Tonbab must ignore events where
  `channel === "tonbab_pos"` unless it wants its own echoes.
- **Audit.** Every processed item is appended to `sync_log`
  (source/direction/action/result/detail), surfaced on
  `/admin/settings/connections`. Timeline entries on synced orders use
  `kind: "sync"` and actor `tonbab-sync`.
