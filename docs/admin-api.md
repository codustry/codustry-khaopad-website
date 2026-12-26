# Admin API v1

A JSON API for back-office integrations (POS, accounting, warehouse, AI
assistants): read orders, products and stock; mark orders fulfilled; record
cash-on-delivery collections; set stock counts. Base path: `/api/v1/admin`. Version: `2026-12-25`.

The public content API (`/api/v1/articles`, …) is separate and unchanged.

## Keys and scopes

Create a key under **Admin → API keys** (super-admin). Pick only the
scopes the integration needs. Send it as:

```
Authorization: Bearer kp_live_…
```

| Scope                | Grants                                                                                                                      |
| -------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| `orders:read`        | `GET /orders`, `GET /orders/{id}`                                                                                           |
| `customers:read`     | Adds customer data to order responses. Without it, `email`, `customer`, addresses and `tax_invoice_request` are `null`.     |
| `fulfillments:write` | `POST /orders/{id}/fulfillments`                                                                                            |
| `payments:write`     | `POST /orders/{id}/payments` (marks an order paid). Never part of a default or connector grant: create a key for it.        |
| `products:read`      | `GET /products`, `GET /products/{id}`, `GET /collections`                                                                   |
| `inventory:read`     | `GET /inventory`                                                                                                            |
| `inventory:write`    | `PUT /inventory/{sku}`, `PUT /inventory`                                                                                    |
| `orders:write`       | Reserved.                                                                                                                   |
| `products:write`     | Reserved for product editing (used by the MCP server).                                                                      |
| `discounts:read`     | `GET /discounts`, `GET /discounts/{id}`, `…/usage`, `GET /discounts/by-external/{external_id}`, `GET /discount-redemptions` |
| `discounts:write`    | `PUT /discounts/by-external/{external_id}`, `…/codes`, `…/codes/disable`, `…/status`                                        |

Each scope grants exactly itself: `inventory:write` does not imply
`inventory:read`. The content wildcard `*:read` covers only the content
read scopes. It never grants an admin scope or a write scope
(`articles:write`, `pages:write`, `products:write`), so existing content
keys gain no new access. Scope names are stable: new ones are added,
existing ones are never renamed.

## Requests and responses

- JSON in and out. Every response has a `Request-Id` header.
- Errors: `{ "error": { "code", "message", "request_id", "details" } }`.

| Status | Codes                                                                                                      |
| ------ | ---------------------------------------------------------------------------------------------------------- |
| 400    | `invalid_request` (`details.param`, `details.field`, or `details.header` for a missing Idempotency-Key)    |
| 401    | `missing_key`, `invalid_key`, `key_revoked`, `key_expired`                                                 |
| 403    | `insufficient_scope` (`details.required`)                                                                  |
| 404    | `not_found`, `sku_not_found`                                                                               |
| 409    | `not_tracked`, `conflict` (e.g. fulfilling an unpaid order, or the same Idempotency-Key still in progress) |
|        | For `POST /orders/{id}/payments`, `details.reason` says which (see that endpoint).                         |
| 413    | `too_large` (body over 256 KB or more than 100 bulk items)                                                 |
| 422    | `idempotency_key_reused`                                                                                   |
| 429    | `rate_limited`                                                                                             |

### Rate limit

120 requests per minute per key. Every response carries
`RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` (seconds).
A 429 adds `Retry-After`.

### Idempotency

`POST` and `PUT` require an `Idempotency-Key` header (any string up to
255 characters; a UUID is ideal). Retrying with the same key and the same
body within 24 hours returns the stored response with
`Idempotent-Replayed: true` and does nothing else. The same key with a
different body is refused with 422. Server errors (5xx) are not stored,
so a retry runs again.

### Pagination

List endpoints return `{ "data": [...], "has_more": bool, "next_cursor": string | null }`.

- `limit`: 1–100, default 50.
- Without `updated_since`: newest first, for browsing.
- With `updated_since=<ISO-8601>`: rows with `updated_at >= updated_since`,
  oldest first, ties broken by id. Use this to sync: store the
  `updated_at` of the last row you processed, re-query from it, and skip
  ids you already have.
- Pass `next_cursor` back as `cursor` with the same other parameters.

## Endpoints

### `GET /orders`

Filters: `updated_since`, `financial_status` (comma list of `pending`,
`paid`, `partially_refunded`, `refunded`, `cancelled`), `channel` (comma
list; prefix with `-` to exclude, e.g. `channel=-tonbab_pos`).

### `GET /orders/{id}`

`{id}` is the order id or its order number (`KHP-…`). Money is integer
satang, copied from the order as it was charged. Refund amounts are
positive. `tax_invoice_request` is present when the buyer gave a tax ID at
checkout.

Payment fields (additive, `api_version` unchanged):

- `payment` — `{ provider, charge_id, method, paid_at }`, or `null` when no
  provider was ever attached. `provider` is `beam`, `stripe`,
  `promptpay_direct` (the shop's own PromptPay QR, still awaiting staff
  confirmation), `manual` (staff recorded the payment; `charge_id` is
  `manual:<payments[].id>`), `cod` (cash on delivery: pending until the
  collection is recorded, then `charge_id` is `manual:<payments[].id>`) or
  `external`. `method` is how the order was paid
  (`promptpay`, `card`, `truemoney`, `linepay`, `shopeepay`,
  `mobile_banking`, `bank_transfer`, `cash`, `cod`, `other`), or `null` when the
  gateway did not say (a hosted page where the buyer picked the method).
- `payments[]` — the money that arrived, one entry per captured payment
  (succeeded and unapplied rows of the payment ledger; pending, failed and
  superseded attempts are left out):

  ```json
  {
    "id": "ptx_…",
    "kind": "charge",
    "provider": "beam",
    "method": "promptpay",
    "status": "succeeded",
    "amount_satang": 202100,
    "currency": "THB",
    "fee_satang": null,
    "provider_charge_id": "chg_…",
    "reference": "KHP-2026-00042",
    "settlement_ref": null,
    "captured_at": "2026-12-25T04:12:09Z",
    "created_at": "2026-12-25T04:10:00Z",
    "resolved_at": null
  }
  ```

  `kind` is `charge` (a gateway payment), `manual` (recorded by staff) or
  `external` (paid in another system, for example a POS sale pushed in).
  `status` is `succeeded` (applied to the order) or `unapplied`: money
  that arrived but did not pay the order — paid after it was cancelled,
  the wrong amount, or a second payment on an already-paid order. An
  unapplied payment never changes `financial_status`; it is a refund-due
  liability until `resolved_at` is set (staff refunded or settled it, or
  a gateway refund of that exact charge arrived).
  `fee_satang` is `null` when the fee is unknown; Khao Pad never computes
  gateway fees. Orders paid before the ledger existed have one entry
  built from the order itself.

- Adding a payment row (or resolving one) bumps `updated_at`.
- `amounts.unapplied_satang` — the sum of unapplied payments not yet
  resolved. Greater than 0 means the store owes the buyer a refund (see
  fixture `orders.get.refund-due.json`).
- `amounts.paid_satang` — the sum of succeeded `payments[].amount_satang`. It equals
  `total_satang` for an order paid once. `net_paid_satang` keeps its
  meaning (`total_satang − refunded_satang` once paid).
- `amounts.cod_fee_satang` — the part of `shipping_satang` that is the
  cash-on-delivery fee; `0` for every other order. Informational: the total
  is still `subtotal − discount + shipping + tax`.
- `discounts[]` — every discount the order applied, in application order
  (product, order, shipping): `{ id, discount_id, external_id, code,
code_external_ref, title, type, class, value, amount_satang,
campaign_id }`. `code` is `null` for an automatic discount. Each line
  has `discount_allocations[]` (`{ order_discount_id, amount_satang }`,
  summing to its `discount_allocated_satang`) and `is_gift` (a gift line
  keeps its list price and is allocated in full).
  `amounts.shipping_discount_satang` (also `shipping.discount_satang`) is
  the part of `discount_satang` paid against shipping. `discount` still
  describes the primary discount (the first typed code, else the
  largest). Orders from before the promotions engine report their single
  discount as one entry. Shapes and invariants:
  [`contracts/connectors/promotions.md`](../contracts/connectors/promotions.md) §5.

`attribution` (added without an api_version change; treat it as optional)
is the web order's marketing source, or `null`. It is `null` when the
shopper didn't accept analytics cookies, and on POS, marketplace and older
orders:

```json
"attribution": {
  "first_touch": {
    "channel": "paid_social", "source": "facebook", "medium": "paid_social",
    "campaign": "xmas-2026", "content": "carousel-a", "term": "none",
    "referrer_host": "facebook.com", "landing_path": "/th/collections/gift-sets",
    "click_id_type": "fbclid", "click_id": "IwAR3xYz", "at": "2026-12-20"
  },
  "last_touch": { "…": "same shape" },
  "discount_code": "XMAS10",
  "referring_article_id": null
}
```

`channel` is one of `direct`, `organic_search`, `paid_search`, `social`,
`paid_social`, `email`, `affiliate` or `referral`. Untagged values are the
literal `none`, and values that failed normalisation are `other`.
`click_id` is `null` without `customers:read`, and also when the shopper
didn't grant marketing consent. `at` is a UTC date. Webhook bodies don't
change: they still point at the order, and receivers read `attribution`
from `GET /orders/{id}`. The field is informational. Report by the order's
own `channel` for POS and marketplace sales.

### `POST /orders/{id}/fulfillments`

```json
{
  "carrier": "kerry",
  "tracking_number": "KEX123",
  "line_ids": null,
  "notify_customer": true,
  "external_ref": "wms:SHP-91"
}
```

Marks a paid order fulfilled (all lines: `line_ids` must be `null`),
records the carrier and tracking number, emits `order.fulfilled` and, if
`notify_customer` is not `false`, sends the shipped email. Returns 201
with the order. If the order is already fulfilled, returns 200 with the
order and changes nothing. An unpaid order is 409, except a cash-on-delivery
order (`payment.provider` `cod`), which ships before it is paid.

### `POST /orders/{id}/payments`

Records money collected outside Khao Pad. Today only cash on delivery:
the courier collected, your back office reconciled the remittance, and
tells Khao Pad which order it pays. Scope `payments:write`.

```json
{
  "source_ref": "tonbab:REM-2026-0042:KHP-2026-00052",
  "method": "cod",
  "amount_satang": 208100,
  "currency": "THB",
  "collected_at": "2026-12-26T09:30:00Z",
  "note": "Kerry COD remittance 2026-12-26"
}
```

- `source_ref` (required): your id for this collection, 1–128 printable
  ASCII characters, not starting with `slip:`. **The same order and
  `source_ref` is one payment forever**: a retry with another
  Idempotency-Key, even days later, returns 200 with the order and records
  nothing. The ledger row's `reference` is this value.
- `amount_satang` must equal `amounts.total_satang`. `collected_at` and
  `note` are optional and kept in the ledger note.
- 201 with the order (now `financial_status: paid`, `payment.provider:
cod`, `payment.method: cod`, one `payments[]` entry with `kind: manual`,
  `provider: cod`, `method: cod`). Goes through the same path as the staff
  **Record payment** button: receipt email, stock committed, `order.paid`
  webhook. The legacy status follows fulfilment (an already delivered
  order stays `delivered`).
- 409 `conflict`, `details.reason`:
  `not_cod` (the order was not placed as cash on delivery),
  `not_pending` (no longer awaiting payment: paid, cancelled, refunded),
  `amount_mismatch` (with `details.total_satang`),
  `source_ref_reused` (that `source_ref` was recorded with another amount).
- 400 `invalid_request` lists every problem in `details.errors`.

Fixtures: `payments.post.request.json`, `payments.post.response.json`.
Validators: `src/lib/server/connectors/payments-contract.ts`.

### `GET /products`, `GET /products/{id}`

Filters: `updated_since`, `status` (`draft`, `active`, `archived`), `sku`.
`{id}` is the product id or handle. Variants are embedded with their
stock at the default location.

`images` lists the product gallery in display order. The first entry is
the featured image. Each entry has `media_id`, `position` (0-based),
`alt` (the product-specific alt text, or `null` to use the media
library's) and `url`, a path on the site's origin
(`/api/media/{media_id}`). A product with no gallery lists its featured
image alone; a product with no images has `[]`. Added in 0057; clients
that ignore unknown fields are unaffected.

`source` is `null` unless the product is fed by a connector's product
sync (0062). For Tonbab it is
`{ kind: "tonbab", tonbab_product_ids, synced_at, hidden_by_source,
price_owner, sync_title_description }`, and each variant carries
`tonbab_variant_id` (or `null`). See
`contracts/connectors/product-sync.md`.

### `GET /inventory`

Stock per SKU at the default location. Filters: `updated_since`, `sku`
(comma list, at most 100).

### `PUT /inventory/{sku}`

```json
{
  "on_hand": 40,
  "observed_at": "2026-12-25T06:00:00Z",
  "source_ref": "wms:mv_8812"
}
```

Sets the **absolute** on-hand count (not a delta). `reserved` is left
alone, so `available = on_hand − reserved`. When `observed_at` is sent,
the newest observation wins: a request older than the last applied one
returns 200 with `"applied": false, "reason": "stale_observed_at"`, so a
delayed retry can't roll stock back. Unknown SKU: 404 `sku_not_found`.
Stock not tracked for that variant: 409 `not_tracked`.

A change writes an audit-log entry and emits `inventory.adjusted`, with
`origin.api_key_id` set to the calling key so an integration can skip its
own echo. An increase triggers back-in-stock emails.

### `PUT /inventory`

```json
{
  "items": [
    { "sku": "A", "on_hand": 4 },
    { "sku": "B", "on_hand": 0, "observed_at": "…" }
  ]
}
```

Up to 100 items, applied in order. Returns
`{ "results": [{ "sku", "applied", "reason?", "error?": { "code", "message" } }] }`.
One bad item never fails the rest.

## Reusing the logic

Route files are thin. The behaviour lives in `src/lib/server/admin-api/`,
so another surface (an MCP server, a connector, a CLI) can call the same
functions:

| Module            | What it holds                                                                  |
| ----------------- | ------------------------------------------------------------------------------ |
| `core.ts`         | `adminApi()` wrapper: key auth, rate limit, scope check, body limits, errors   |
| `idempotency.ts`  | `withIdempotency()` store and replay                                           |
| `pagination.ts`   | `parseListParams()`, cursor encode/decode, keyset `cursorWhere()`              |
| `orders.ts`       | `listOrders()`, `getOrderRow()`, `serializeOrders()`                           |
| `fulfillments.ts` | `parseFulfilBody()`, `fulfilOrder()`                                           |
| `catalog.ts`      | `listProducts()`, `getProduct()`, `listInventory()`, `setOnHand()`             |
| `stock.ts`        | `applyStock()`, `applyStockBulk()` (setOnHand + audit, webhook, back-in-stock) |

Scope names and `scopeAllows()` are in `src/lib/api-scopes.ts`. Response
shapes are pinned by the fixtures in `contracts/connectors/fixtures/`.

## Promotions

Discount endpoints for connectors (`discounts:read`, `discounts:write`):
create or update a promotion by its external id, add personal or bulk
codes (up to 500 per request, one result per item), disable codes,
pause or archive a promotion, read promotions, usage and the redemption
feed, and list collections to target. The wire shapes and rules are in
[`contracts/connectors/promotions.md`](../contracts/connectors/promotions.md),
with fixtures in `contracts/connectors/fixtures/`; the code is
`src/lib/server/admin-api/discounts.ts`. The Tonbab pairing includes
both scopes. Promotions pushed this way are evaluated by the promotions
engine only, never by the v1 single-discount path.
