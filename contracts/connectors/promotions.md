# Promotions v2: connector contract additions

Status: **served** for the scopes, endpoints, events and order payload (§1–§5).
§7 (cross-channel reservation) is still marked "not served yet" below
until the reservation client lands. An order written before the
promotions engine reports its single discount as one `discounts[]`
entry (`id: "odl_<order id>"`), with its lines' allocations pointing at
it. A connector (for example a back-office system such as
Tonbab that acts as the promotion master for several sales channels)
pushes promotions and codes with these calls.

Everything here is **additive** to `api_version 2026-12-25`. Existing
keys keep their meaning, and existing pairings keep working: the new
scopes are only granted on request.

- Shapes and validators: `src/lib/server/connectors/promotions-contract.ts`
- Fixtures (source of truth for shapes): `contracts/connectors/fixtures/`
- Fixture generator: `npx tsx contracts/connectors/gen-promotions.ts`
- Contract test: `src/lib/server/connectors/promotions-contract.node.test.ts`
  (validates every fixture, checks the money, verifies the signatures,
  and fails if a fixture differs from what the generator builds)
- Server test: `src/lib/server/admin-api/discounts.integration.node.test.ts`
  sends the fixture requests to the real endpoints and compares every
  response with its fixture (only generated ids and timestamps differ)

Conventions are the Admin API's (see `docs/admin-api.md`): base URL
`{site_url}/api/v1/admin`, integer satang (`*_satang`), ISO-8601 UTC
timestamps, opaque ids, `{ data, has_more, next_cursor }` pagination,
`Idempotency-Key` required on every `POST`/`PUT`, the standard error
envelope.

## 1. Scopes and capabilities

| Scope             | Grants                                                 |
| ----------------- | ------------------------------------------------------ |
| `discounts:read`  | list promotions, codes, usage and the redemption feed  |
| `discounts:write` | upsert promotions, add or disable codes, change status |

- A new Tonbab pairing includes both scopes, and its webhook
  subscription includes the four `discount.*` events (§4). Pushing
  promotions and codes is the connector's job, and every promotion it
  manages stays read-only in the Khao Pad admin apart from **Pause on
  this site**.
- An existing pairing gets them from Settings → Apps & channels →
  Tonbab → **Grant discount access** (super admin). Khao Pad adds the
  scopes to the existing key and the events to its subscription
  (audited as `connector.scopes_change`) and sends
  `connector.scopes_changed` with `{ connector_id, scopes }`; the
  connector re-reads `health`.
- Any other API key can be given the scopes by name. Its promotions are
  stored under `source = "api_key:<key id>"`.
- `GET /connectors/{id}/health` gains `capabilities`. It lists
  `discounts.v2` when the connector's key holds both discount scopes. A
  connector enables promotion push for a site only when it sees
  `discounts.v2`. `discounts.central_reserve` (§7, not served yet) will
  mean the site calls the connector's reserve API for
  `redemption_scope: "global"` codes.
- For the central reserve, the `activate` body gains
  `tonbab.promotions_api: { base_url, token }`: a token scoped to
  reserving codes for this channel. Khao Pad stores it sealed in the
  secrets registry; re-activation rotates it.

## 2. The promotion (neutral form)

Body of `PUT /discounts/by-external/{external_id}`. The connector's own
promotion id is the `external_id`. Fixture:
`discounts.put.request.json` (a personal-code gift with purchase).

| Field                                 | Notes                                                                                                                                                                                                                                  |
| ------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `version`                             | Monotonic integer. Khao Pad applies a push only if `version` is greater than the stored one.                                                                                                                                           |
| `title`, `title_localizations`        | `{ th, en }`. Shown on the receipt and in the admin.                                                                                                                                                                                   |
| `status`                              | `draft` \| `active` \| `paused` \| `ended` \| `archived`                                                                                                                                                                               |
| `type`                                | `amount_off_products` \| `amount_off_order` \| `buy_x_get_y` \| `gift_with_purchase` \| `free_gift` \| `free_shipping` \| `spend_tiers`                                                                                                |
| `class`                               | Optional; derived from `type` (`product`, `order`, `shipping`; `spend_tiers` with `targets` is `product`). If sent, it must match.                                                                                                     |
| `method`                              | `code` (needs `code_set`) \| `automatic` (no `code_set`)                                                                                                                                                                               |
| `value`                               | `amount_off_*` only. `{ kind: percent\|fixed, percent (0 < p ≤ 100, 2 decimals), fixed_satang, applies_on_each_item, max_discount_satang }`. `max_discount_satang` caps a percent ("20% up to ฿500").                                  |
| `targets`                             | `{ scope: all\|products\|variants\|collections, product_skus, variant_skus, collection_refs, exclude_variant_skus, exclude_on_sale }`. Products are matched by **SKU** (the contract join key); collections by Khao Pad slug or id.    |
| `conditions`                          | `min_subtotal_satang` **or** `min_quantity` (never both); `buys { items, quantity \| amount_satang }` for BXGY; `tiers [{ min_subtotal_satang \| min_quantity, value }]` in ascending order for `spend_tiers`.                         |
| `rewards`                             | BXGY: `{ items, quantity, percent }` (100 = free). Gift: `{ gift_variant_sku, quantity, auto_add, when_out_of_stock: skip\|block }`.                                                                                                   |
| `max_shipping_satang`, `destinations` | `free_shipping` only. Only rates ≤ the max qualify; `destinations { countries: ["TH"], postcodes: ["10110"] }`.                                                                                                                        |
| `eligibility`                         | `{ customers: all\|listed\|segment, customer_refs, emails (lower-case), phones (E.164), segment: first_order\|members\|tier:<id>, signed_in_only }`                                                                                    |
| `combines_with`                       | `{ product, order, shipping }`. Mutual: A and B stack only if each allows the other's class. Omitted = combines with nothing.                                                                                                          |
| `uses_per_order_limit`                | BXGY: how many times the reward repeats in one order.                                                                                                                                                                                  |
| `starts_at`, `ends_at`                | UTC. A code's effective end is `min(ends_at, code.expires_at)`.                                                                                                                                                                        |
| `caps`                                | `{ total_uses, per_customer, budget_satang }`. Per-customer identity is the signed-in user, else lower-case email, else E.164 phone.                                                                                                   |
| `redemption_scope`                    | `per_channel` (validated locally only) \| `global` (one count across channels; §7).                                                                                                                                                    |
| `offline_policy`                      | `accept` (default) \| `reject`: what to do with a `global` code when the connector is unreachable.                                                                                                                                     |
| `campaign_id`, `priority`             | Opaque grouping for reports; `priority` only breaks ties.                                                                                                                                                                              |
| `code_set`                            | `{ kind: "shared", shared_code }` or `{ kind: "unique", unique: { max_uses_per_code, expiry: none\|relative(days_from_issue)\|absolute(at), bind: none\|customer\|email\|phone\|email_or_phone } }`. Unique codes arrive through §3.2. |

`channels` and `channel_mode` are not sent: they are the connector's
business. Unknown keys are rejected.

**Code rule** (every channel): upper-case `A–Z`, `0–9`, single hyphens
between groups, 4–32 characters, unique per site across all promotions.
Comparison ignores case and surrounding whitespace. Codes created in the
Khao Pad admin for local promotions keep their existing rule
(2–32 characters, `_` allowed).

**Phones** are E.164 (`+66812345678`). Khao Pad accepts `0812345678` from
its own forms and normalises it; on the wire it is always E.164.

## 3. Endpoints Khao Pad serves

| Method and path                                                   | Scope           | Fixtures                                                                                                                                                   |
| ----------------------------------------------------------------- | --------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `PUT /discounts/by-external/{external_id}`                        | discounts:write | `discounts.put.request.json` → `discounts.put.response.json`; stale → `discounts.put.stale.response.json`; 422 → `discounts.put.unsupported.response.json` |
| `GET /discounts`                                                  | discounts:read  | `discounts.list.json` (`updated_since`, `source`, `status`, pagination)                                                                                    |
| `GET /discounts/{id}`, `GET /discounts/by-external/{external_id}` | discounts:read  | one item of `discounts.list.json`, with `counts`                                                                                                           |
| `POST /discounts/by-external/{external_id}/codes`                 | discounts:write | `discount-codes.post.request.json` → `discount-codes.post.response.json`                                                                                   |
| `POST /discounts/by-external/{external_id}/codes/disable`         | discounts:write | `discount-codes.disable.request.json` → `discount-codes.disable.response.json`                                                                             |
| `POST /discounts/by-external/{external_id}/status`                | discounts:write | `discounts.status.request.json` → `discounts.status.response.json`                                                                                         |
| `GET /discounts/{id}/usage`                                       | discounts:read  | `discounts.usage.json`                                                                                                                                     |
| `GET /discount-redemptions`                                       | discounts:read  | `discount-redemptions.list.json` (`updated_since` feed, oldest first)                                                                                      |
| `GET /collections`                                                | products:read   | `{ id, slug, title, product_ids }`, so a connector can target collections                                                                                  |

### 3.1 Upsert

- `external_id`: 1–200 characters of `A–Z a–z 0–9 _ . : -`.
- A promotion belongs to the key's `source` (`connector:<id>` for a
  connector's key). `GET`/`POST …/by-external/{external_id}…` only see
  the calling key's own promotions; `GET /discounts` lists all of them.
- `Idempotency-Key` is required; `<external_id>:v<version>` is a good key.
  The same key with the same body replays the stored answer
  (`Idempotent-Replayed: true`); the same key with another body is
  `409 idempotency_key_reused`.
- Applied only when `version` > the stored version. Otherwise
  `200 { applied: false, reason: "stale_version" }` with the stored
  `version`.
- `400 invalid_request` with `details.errors[]` (every problem, one
  line each) when the body breaks a rule of §2.
- A type or feature the site can't run: `422 unsupported_feature` with
  `details.features[]`. Nothing is written. Features:
  `gift_variant_not_found` (the gift SKU isn't an active variant here),
  `segment_not_supported` (only `first_order` and `members` are).
- Applied with a caveat, listed in `warnings[]`: `sku_not_found` (a
  target SKU isn't sold here yet; targets match by SKU at checkout, so
  it starts matching once the product exists), `collection_not_found`,
  `customer_refs_ignored` (this site binds by email and phone only),
  `budget_not_enforced` (stored for reports; the connector enforces it).
- `code_set.shared_code` must be free on this site:
  `409 conflict` with `details.reason: "code_taken"` otherwise. Changing
  it on a later version disables the old text.
- Rows created this way have `source = "connector:<connector_id>"` and
  are read-only in the Khao Pad admin, apart from **Pause on this site**
  (`paused_locally`), which raises `discount.updated`.

### 3.2 Codes batch

- At most **500** codes per request. Larger sets go in sequential
  batches (500 × 120 requests/minute).
- One result per item, in request order:
  `created` (new), `exists` (same code and same `external_ref`, so a
  retry is safe), `code_taken` (the text belongs to another code or
  promotion), `invalid` (fails the code rule or a binding format). One
  bad item never fails the batch.
- Binding: `customer_email` (lower-case) and `customer_phone` (E.164).
  When either is set, the checkout identity must match at least one of
  them. `customer_ref` is accepted for the connector's own bookkeeping
  and does not bind on this site.
- `expires_at` is per code. `max_uses` is per code (`1` = single use,
  `null` = unlimited). A code sent **without** the key takes the
  promotion's `code_set.unique` default (`max_uses_per_code`, and an
  expiry of `days_from_issue` from now or the absolute `at`); an
  explicit `null` means none.
- `404 not_found` for an unknown `external_id`; `409 conflict` for an
  automatic promotion (it has no codes).

### 3.3 Disable (burn propagation)

- `{ codes: [{ external_ref | code, reason: used_elsewhere|manual|expired }] }`,
  at most 500, idempotent.
- `held_by_order`: the code is reserved by an unpaid Khao Pad order. It
  is disabled for new use; the existing reservation stays and finishes
  normally (paid → redeemed, cancelled or expired → released).

### 3.4 Status

`{ status: active|paused|archived }` pauses or archives a whole
promotion without a full upsert.

### 3.5 Usage and the redemption feed

- Usage: `{ reserved, redeemed, released_30d, discount_satang, orders, by_code_status: { active, used, disabled, expired } }`.
- The feed is the safety net for missed events, read like the order
  poll (`updated_since` with a 10-minute overlap, dedupe by `id`).
  It has one row per (promotion, order): a use moves from `reserved` to
  `redeemed` or `released` and its `updated_at` moves with it. A
  released use reports `amount_satang: 0`. `customer` is `null` without
  `customers:read`.
- `GET /collections` also returns `title_localizations`, `status` and
  `updated_at`, and pages like the other lists.

## 4. Events

Thin events with signature v2, sent on the existing retry schedule.
Fixtures: `webhook.discount.{reserved,redeemed,released,updated}.body.json`
and `.headers.json` (real signatures over the exact bytes, keyed with
the test secret in `_test`).

| Event               | When                                                                                  | `data`                                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `discount.reserved` | An order is created holding a code with `max_uses` from a connector-managed promotion | `discount_id, external_id, code, code_external_ref, order_id, order_number, channel, central_status, updated_at` |
| `discount.redeemed` | The order is paid                                                                     | the same plus `amount_satang`                                                                                    |
| `discount.released` | The order is cancelled or expires before payment                                      | the same plus `reason: cancelled\|expired`                                                                       |
| `discount.updated`  | A local pause or resume of a connector-managed row                                    | `discount_id, external_id, status, paused_locally, updated_at`                                                   |

- Sent for connector-managed promotions (and local ones if the connector
  opts in). The no-echo rule does not apply: these are facts about Khao
  Pad orders.
- A connector should burn the code on its other channels on
  `discount.reserved` (provisionally), confirm on `redeemed`, and
  un-burn on `released`.

## 5. Order payload additions

Fixture: `orders.get.stacked-discounts-gwp.json`: a gift-with-purchase
code, an automatic 10% off the order and free shipping on one order.
These keys appear once the site reports `discounts.v2`; older readers
ignore them.

- `amounts.shipping_discount_satang`: the part of `discount_satang`
  paid against shipping.
- `shipping.discount_satang`: the same number, next to the shipping
  amount.
- `discounts[]`: one entry per applied discount:
  `{ id, discount_id, external_id, code, code_external_ref, title, type, class, value, amount_satang, campaign_id }`.
- `lines[].discount_allocations[]`: `{ order_discount_id, amount_satang }`.
- `lines[].is_gift`: `true` for a line added by a gift promotion. The
  line keeps its list price and carries a 100% allocation, so it nets
  to 0 and still takes stock.
- `discount` (v1) stays: it describes the **primary** discount (the
  first code-based one, else the largest). Its `kind` can now also be a
  v2 `type` when the primary discount has no v1 equivalent.

Invariants (checked by `checkOrderDiscountInvariants`):

1. Σ `discounts[].amount_satang` = `amounts.discount_satang`.
2. Per line, Σ `discount_allocations` = `discount_allocated_satang`.
3. Σ lines' `discount_allocated_satang` + `amounts.shipping_discount_satang` = `amounts.discount_satang`.
4. `total = subtotal − discount + shipping + tax_satang` (unchanged).
5. A gift line's allocation equals its subtotal.

A free-shipping order still has every line allocation at 0, as today;
`shipping_discount_satang` makes that explicit.

## 6. Error codes at checkout (storefront, not the Admin API)

The storefront discount endpoints keep their response shape and gain
reasons: `CODE_EXPIRED`, `NOT_YOUR_CODE` (only once the checkout email
or phone is known, still rate-limited), `FIRST_ORDER_ONLY`,
`NOT_COMBINABLE`, `GIFT_OUT_OF_STOCK`, `MAX_CODES`. A disabled code and
an internal placeholder code both answer `NOT_FOUND`.

## 7. Cross-channel single-use codes (`redemption_scope: "global"`, not served yet)

- Khao Pad first takes its own atomic reservation, then calls the
  connector's reserve API (1.5 s timeout):
  `POST {base_url}/api/v1/promotions/codes/reserve` with
  `Idempotency-Key: khaopad:<connector_id>:<order_id>:<code>` and
  `{ code, channel_store_id, order_ref, customer { email, phone }, amount_satang, ttl_seconds }`.
  Then `…/reservations/{id}/commit` on payment and `…/release` on
  cancel or expiry. Both are idempotent.
- `409 code_used`: the local reservation is dropped and the code is
  refused ("โค้ดนี้ถูกใช้แล้ว / This code has already been used").
- Unreachable (timeout, 5xx, network):
  - `offline_policy: accept` keeps the local reservation, sets
    `central_status: pending`, and retries in the background. A later
    `code_used` sets `central_status: conflict`; the order is **not**
    cancelled and shows up in the connector's conflict list.
  - `offline_policy: reject` refuses the code ("ตรวจสอบโค้ดไม่ได้ชั่วคราว /
    Can't verify this code right now").
- `ttl_seconds` follows the order's own unpaid window; a lapsed TTL
  still accepts a later commit.
- Total caps shared across channels are **soft**: they can overshoot by
  the number of orders in flight.
- A refund never gives a single-use code back.
