# Promotions v2: connector contract additions

Status: **served**: scopes, endpoints, events, order payload and
cross-channel reservation (§1–§7). An order written before the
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
  `discounts.v2`. `discounts.central_reserve` (§7) means the site calls
  the connector's reserve API for `redemption_scope: "global"` codes; it
  is listed once `activate` has carried `promotions_api` (below).
- For the central reserve, the `activate` body gains
  `tonbab.promotions_api: { base_url, token }`: a token scoped to
  reserving codes for this channel. Khao Pad stores it sealed in the
  secrets registry (`TONBAB_PROMOTIONS_TOKEN`, never echoed);
  re-activation rotates it. `base_url` must be https.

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

## 7. Cross-channel single-use codes (`redemption_scope: "global"`)

Fixtures: `central-reserve.{reserve,commit,release}.request.json` (the
exact bytes), `.headers.json` (real signatures, test secret in `_test`)
and the `.response.json` files. Client and its contract test:
`src/lib/server/connectors/tonbab-promotions.ts`,
`tonbab-promotions.node.test.ts`; end to end:
`src/plugins/shop/checkout-central.integration.node.test.ts`.

- At checkout start Khao Pad prices and locks the cart, takes its own
  atomic reservation for every discount, then calls the connector's
  reserve API for each global code (1.5 s timeout), before the order
  is written:
  `POST {base_url}/api/v1/promotions/codes/reserve` with
  `Authorization: Bearer <token>`,
  `Idempotency-Key: khaopad:<connector_id>:cart:<cart_id>:<CODE>`
  (stable per cart and code, so a shopper resubmitting after a timeout
  replays the first reservation; on a replay Tonbab returns the same
  reservation and moves its `order_ref` to the one sent; once a
  reservation is released or lapsed, the key no longer replays it),
  `Khaopad-Signature` (v2, the connector's webhook signing secret over
  the exact body) and
  `{ code, channel_store_id, order_ref, customer { email, phone }, amount_satang, ttl_seconds }`
  (email lower-case, phone E.164). The answer is
  `{ reservation_id, expires_at }`; Khao Pad keeps the id on the
  redemption (`central_status: reserved`).
- Then `POST …/reservations/{id}/commit` `{ order_ref, amount_satang }`
  when the order is paid and `POST …/reservations/{id}/release`
  `{ order_ref, reason: cancelled|expired|aborted }` when it is cancelled
  or expires unpaid. Both run as connector sync jobs (retried with
  backoff; `Idempotency-Key: khaopad:<connector_id>:<order_id>:<CODE>`
  plus `:commit` / `:release`); the shop sweep re-queues any paid order
  still `reserved`. Done: 2xx, and for commit `409 already_committed`,
  for release `409 already_released`, `409 reservation_expired` or
  `404`. Retried: 429, 5xx, network. Any other answer, **including a
  commit answered `409 reservation_expired`**, sets `central_status:
conflict`, writes the order's timeline and the connector's activity
  log: the use was not counted at Tonbab and a person has to look.
- After a reserve whose answer never arrived (timeout, network, 5xx),
  Khao Pad queues `POST {base_url}/api/v1/promotions/codes/release`
  `{ code, order_ref, reason: "aborted" }` (`Idempotency-Key` = the
  reserve key plus `:release`) to run 10 minutes later: release whatever
  that order_ref holds for the code. Done: 2xx, 404, `409
already_released` / `reservation_expired`. A resubmit that reserves
  the code for the same cart within the 10 minutes cancels the job.
- `409 code_used`: the local reservation is dropped, no order is
  written, the code comes off the cart and is disabled on this site
  (`used_elsewhere`); the shopper sees "This code has already been used
  up." (`DISCOUNT_INVALID`, `MAX_REDEMPTIONS_HIT`). This is the only
  answer that disables a code.
- `409 code_reserved` (held by an order in flight): the code comes off
  the cart, is **not** disabled, and checkout/start answers
  `409 DISCOUNT_HELD` ("try again in a few minutes").
- Any other 4xx about the code (400, 422, another 409): the code comes
  off the cart, is not disabled (`DISCOUNT_INVALID`, `NOT_ELIGIBLE`).
- Unreachable (timeout, 5xx, 429, network), an answer about our setup
  (401, 403, 404: token, scope or base URL), or no promotions API
  configured: **the code is refused (fail closed)**. No order is written,
  the code stays on the cart, and checkout/start answers
  `409 DISCOUNT_UNVERIFIABLE` ("ตรวจสอบโค้ดส่วนลดไม่ได้ชั่วคราว ลองอีกครั้ง
  ในอีกสักครู่ หรือนำโค้ดออกเพื่อดำเนินการต่อ / We can't verify your
  discount code right now. Try again in a moment, or remove it to
  continue."). `offline_policy` is accepted on the wire and ignored:
  there is no accept-and-reconcile mode. Codes scoped to this channel,
  and the site's own promotions, never call the connector and keep
  working.
- `ttl_seconds` follows the order's own unpaid window
  (`SHOP_PENDING_ORDER_EXPIRY_HOURS`, default 48 h). A cash-on-delivery
  order stays unpaid until the cash is collected and only commits then,
  so its reservation asks for the COD hold plus a day (45 + 1 days =
  3,974,400 s); Tonbab must accept a TTL that long. A release lost in
  transit is covered by the TTL.
- Total caps shared across channels are **soft**: they can overshoot by
  the number of orders in flight.
- A refund never gives a single-use code back.
