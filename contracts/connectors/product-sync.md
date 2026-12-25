# Product sync: Tonbab ↔ Khao Pad (contract addendum, `2026-12-25`)

This adds continuous two-way product sync to the Tonbab connector
contract. Everything in the base contract (pairing, auth, signatures,
money in satang, the Admin API) still applies. The change is additive,
so `api_version` stays `2026-12-25`.

Code: `src/lib/server/connectors/product-sync/` (wire format in
`contract.ts`, ownership rules in `ownership.ts`). Fixtures:
`fixtures/inbound.products-push.*.json`.

## 1. What changes in the ownership table

The base contract said: "Web prices, product content, SEO: Khao Pad.
Tonbab reads them and never writes them." That rule is now
**field by field**:

| Field                            | Owner                                                                                                                                                        | Direction                                  |
| -------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------ |
| SKU, barcode                     | **Tonbab**                                                                                                                                                   | Tonbab → Khao Pad                          |
| Variants and options (structure) | **Tonbab**                                                                                                                                                   | Tonbab → Khao Pad                          |
| Weight, cost                     | **Tonbab**                                                                                                                                                   | Tonbab → Khao Pad                          |
| Brand (Khao Pad `vendor`)        | **Tonbab**                                                                                                                                                   | Tonbab → Khao Pad                          |
| Stock (`on_hand`)                | **Tonbab** (unchanged)                                                                                                                                       | `PUT /inventory`, unchanged                |
| Regular selling price            | **Tonbab** when the store setting `priceOwner = tonbab` (the default); **Khao Pad** when `priceOwner = khaopad`                                              | owner → other                              |
| Web title and description        | **Khao Pad**. Tonbab's name and description seed a new product once. They keep flowing only while the product's "keep title/description in sync" flag is on. | Tonbab → Khao Pad only when the flag is on |
| SEO, slug                        | **Khao Pad**                                                                                                                                                 | Khao Pad → Tonbab (read-only)              |
| Images and gallery               | **Khao Pad**. Tonbab images are copied once when the product is created or imported, or when an admin clicks "Update from Tonbab".                           | Khao Pad → Tonbab (read-only)              |
| Collections, tags                | **Khao Pad**. A Tonbab category is only a suggestion on the Import screen.                                                                                   | Khao Pad → Tonbab (read-only)              |
| Publish status                   | **Khao Pad**. Tonbab never publishes anything.                                                                                                               | Khao Pad → Tonbab (read-only)              |
| Compare-at price, promotions     | **Khao Pad**                                                                                                                                                 | Khao Pad → Tonbab (read-only)              |

Because each field has one owner and data only flows away from it, the
two systems never both write the same field, so there are no
same-field conflicts to resolve. If Tonbab sends a field Khao Pad owns
(`compare_at_satang`, `seo`, `slug`, `collections`, `tags`,
`publish_status`, `published`, `promotions`, `web_status`, `handle`),
Khao Pad ignores it and returns it in `ignored_fields`.

**Sales on synced products.** In Khao Pad the variant price is what the
customer pays; compare-at is only the struck-through "was" price. While
`priceOwner = tonbab`, Tonbab's price is the charged price and every
push resets it, so raising compare-at shows a sale badge but does not
lower what the customer pays. To run a sale, lower the price in Tonbab,
use a Khao Pad promotion or automatic discount, or set
`priceOwner = khaopad`.

**Amendment to the base contract §0:** Tonbab may write the regular
selling price, but only through this push and only while
`priceOwner = tonbab`. It still never writes compare-at prices, content,
SEO, images, collections or publish status.

## 2. Store settings (Khao Pad `site_settings`, key `connectors.tonbab.product_sync`)

| Setting                    | Default  | Meaning                                                                                                                 |
| -------------------------- | -------- | ----------------------------------------------------------------------------------------------------------------------- |
| `priceOwner`               | `tonbab` | Who owns the regular price. With `khaopad`, Tonbab's price only seeds new products.                                     |
| `syncTitleDescription`     | `false`  | The store default for "keep title/description in sync". Each product can override it.                                   |
| `hideWhenArchivedInTonbab` | `true`   | When Tonbab archives a product, deletes it, or turns off "sell online", Khao Pad moves it to draft and flags it.        |
| `autoCreateDrafts`         | `true`   | When Tonbab marks a new product "sell online", Khao Pad creates it as a **draft**. It is never published automatically. |

`GET /connectors/{id}/health` returns these values as `product_sync`, so
Tonbab can show them and lock the fields it does not own.

## 3. Push: Tonbab → Khao Pad

```
POST {site_url}/api/connectors/tonbab/products
Content-Type: application/json
Tonbab-Signature: t=<unix>,v1=<hex HMAC-SHA256(inbound_secret, "<t>.<raw body>")>
```

This uses the same signer, secret and 300-second tolerance as the POS
push (base contract §7). The legacy base64 header is **not** accepted
here.

**Grant:** the connector must be `active` or `paused`, and its
`products.sync` capability must be on. A super admin turns it on under
Settings → Apps & channels → Tonbab. It is off for existing
installations until someone turns it on. If it is off, the push returns
403 `PRODUCT_SYNC_DISABLED`.

### Body

The body is a list of **full snapshots, never deltas**. Send at most
100 items per request (fixture: `inbound.products-push.body.json`).

```json
{
  "source": "tonbab",
  "api_version": "2026-12-25",
  "sent_at": "2026-12-25T04:10:05Z",
  "items": [
    {
      "tonbab_product_id": "8b1d…0001",
      "revision": 7,
      "updated_at": "2026-12-25T04:10:00Z",
      "sell_online": true,
      "status": "active",
      "name": {
        "th": "น้ำหอม Oud Rose 50 มล.",
        "en": "Oud Rose Eau de Parfum 50 ml"
      },
      "description": { "th": "…", "en": null },
      "brand": "Example Brand",
      "price_includes_vat": true,
      "category": {
        "id": "Perfume",
        "name": { "th": "น้ำหอม", "en": "Perfume" }
      },
      "options": [],
      "variants": [
        {
          "tonbab_variant_id": "8b1d…0001",
          "sku": "EX-OUD-50",
          "barcode": "8850000001234",
          "option_values": [],
          "price_satang": 289000,
          "cost_satang": 81050,
          "weight_grams": 320,
          "status": "active"
        }
      ],
      "images": [
        {
          "id": "c0ffee00-…",
          "url": "https://cdn.tonbab.example/public/product-photos/…webp",
          "sha256": "9f2b…",
          "alt": null,
          "position": 0
        }
      ]
    }
  ]
}
```

Field rules:

- `revision` is an integer and only ever goes up for each product. Khao
  Pad treats `(tonbab_product_id, revision)` as the idempotency key:
  - a lower revision than the one already applied → `skipped` /
    `stale_revision`;
  - the same revision → `unchanged`;
  - a higher revision → applied.
- `status` is `active`, `archived` or `deleted`. A `deleted` item may
  have no variants (a tombstone).
- `sell_online` is Tonbab's "Publish to website" flag for this store.
- Each variant needs a `sku` (exact, case-sensitive, trimmed; base
  contract §0). Values must be unique within the item. `option_values`
  has one entry per option, in the same order as `options`, and each
  value must be listed in that option.
- Money fields are integer satang. `price_satang: null` means Tonbab has
  no price, and the web price is left as it is. `price_includes_vat`
  defaults to `true`. If it differs from the store's "prices include
  tax" setting, the price is not applied and the result carries the
  warning `price_vat_mode_mismatch`. Khao Pad never adds or removes VAT
  itself.
- `weight_grams` is an integer number of grams. Tonbab converts from kg.
- Image `url` must be `https://` on a public host, ≤ 10 MB, PNG, JPEG,
  WebP or GIF, at most 20 per item. `sha256` is optional; when given,
  Khao Pad dedupes on it before fetching. Images are copied into Khao
  Pad's R2 media library, and each one is copied only once (deduped by
  image `id` and by content hash).
- Grouping: Tonbab has one row per SKU today, so send one item per SKU
  with `options: []` and `tonbab_variant_id = tonbab_product_id`. To
  publish several SKUs as one web product with options (sizes), send a
  group item whose `tonbab_product_id` is a stable group id and list the
  SKUs as variants.

### Response

The response is `200 { ok: true, api_version, results: [...] }`, with
results in request order (fixture: `inbound.products-push.response.json`).

| `result`    | Meaning                                                                                                                                                             |
| ----------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `created`   | A draft product was created during this request.                                                                                                                    |
| `queued`    | A draft will be created by a background job, normally within a minute. Its `product_id` shows up on a later push or in `GET /products`.                             |
| `linked`    | Matched an existing Khao Pad product by SKU and linked it. Tonbab-owned fields were applied; Khao Pad's content was kept.                                           |
| `updated`   | Tonbab-owned fields were applied to a linked product.                                                                                                               |
| `staged`    | Stored for the Import screen; nothing on the site changed. This happens when `sell_online` is false and the product is unlinked, or when `autoCreateDrafts` is off. |
| `unchanged` | This revision was already applied.                                                                                                                                  |
| `skipped`   | Not applied. `reason` is `stale_revision` or `deleted_in_khaopad`.                                                                                                  |
| `error`     | `code` + `message` (+ `field`). Retry only these items.                                                                                                             |

Each result may also carry `ignored_fields` (Khao Pad-owned keys you
sent) and `warnings`: `needs_english_title`, `no_price`,
`price_vat_mode_mismatch`, `options_mismatch`,
`title_sync_needs_single_source`, `variant_missing_in_tonbab`,
`hidden_on_web`, `available_again`.

Item error codes:

| Code           | Meaning                                                                                                    |
| -------------- | ---------------------------------------------------------------------------------------------------------- |
| `INVALID_ITEM` | The item failed validation; `field` says where.                                                            |
| `SKU_CONFLICT` | The item's SKUs belong to more than one Khao Pad product. A merchant must resolve it on the Import screen. |
| `SKU_TAKEN`    | A SKU is already linked to a different Tonbab variant.                                                     |
| `INTERNAL`     | Unexpected; retry with backoff.                                                                            |

Request errors (UPPER_SNAKE, like the POS push):

| Status | Codes                                                                              |
| ------ | ---------------------------------------------------------------------------------- |
| 503    | `NO_PLATFORM`, `SYNC_NOT_CONFIGURED`                                               |
| 401    | `MISSING_SIGNATURE`, `MALFORMED_SIGNATURE`, `STALE_SIGNATURE`, `INVALID_SIGNATURE` |
| 403    | `PRODUCT_SYNC_DISABLED`                                                            |
| 400    | `INVALID_JSON`, `MALFORMED_PAYLOAD`                                                |
| 413    | `BATCH_TOO_LARGE` (more than 100 items)                                            |

A request error rejects the whole batch. An item problem is only ever a
per-item result.

### Matching and linking (first time Khao Pad sees a `tonbab_product_id`)

1. Khao Pad looks up its variants by the item's SKUs.
2. If they all belong to **one** Khao Pad product, it links them
   (`linked`). Several Tonbab items may feed one Khao Pad product, one
   per variant. Title/description sync then needs a single source, so
   it is skipped with a warning.
3. If they belong to **several** Khao Pad products → `SKU_CONFLICT`.
4. If none match: when `sell_online`, `status = active` and
   `autoCreateDrafts`, a draft is created (`queued`). Otherwise the item
   is `staged`.
5. After linking, variants are tracked by `tonbab_variant_id`, so a SKU
   renamed in Tonbab follows the variant.

### Lifecycle

| Tonbab event                                   | Khao Pad behaviour                                                                                                                                                                                                |
| ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| "Sell online" turned on for a new product      | A draft is created and its images are copied. It is never auto-published.                                                                                                                                         |
| Fields Tonbab owns are changed                 | They are applied within about a minute (push on change).                                                                                                                                                          |
| A variant is added                             | It is added to the linked product when the option names match. Otherwise the warning `options_mismatch` is returned and nothing is added.                                                                         |
| A variant disappears from the snapshot         | It is flagged (`variant_missing_in_tonbab`) and **never deleted**.                                                                                                                                                |
| Archived, deleted, or "sell online" turned off | With `hideWhenArchivedInTonbab`, the product is moved to draft and flagged "hidden by Tonbab". When Tonbab makes it active again, only the flag is cleared and the merchant republishes. Nothing is ever deleted. |
| Deleted in Khao Pad                            | Later pushes return `skipped` / `deleted_in_khaopad`. Khao Pad never recreates it on its own; an admin can import it again.                                                                                       |

### Catching up after an outage

Tonbab keeps an outbox. After a successful push it records, per
product, the `revision` that Khao Pad acknowledged (any result except
`error`). A sweep pushes every product whose current revision is higher
than its acknowledged one, oldest first, in batches of 100. It retries
429/5xx/timeouts with backoff and jitter. Because snapshots are full,
replaying them is safe. A daily full reconcile (every "sell online"
product) is recommended.

## 4. Khao Pad → Tonbab (read-only for Tonbab)

- **Events:** the Tonbab subscription receives `product.created`,
  `product.updated` and `product.deleted`, with `data: { product_id,
updated_at }`. `product.created` and `product.deleted` are added to the
  connector's events when product sync is turned on.
- **Read:** `GET /api/v1/admin/products?updated_since=…` (`products:read`,
  unchanged) is the source of truth for Khao Pad-owned fields. Each
  product gains `source`:

```json
"source": {
  "kind": "tonbab",
  "tonbab_product_ids": ["8b1d…0001"],
  "synced_at": "2026-12-25T04:10:06Z",
  "hidden_by_source": false,
  "price_owner": "tonbab",
  "sync_title_description": false
}
```

`source` is `null` for products that are not linked. Each variant gains
`tonbab_variant_id` (or `null`).

- **Products created in Khao Pad:** when Tonbab gets `product.created`,
  or finds a product with `source: null` while polling, it creates a
  Tonbab product for each variant SKU it does not know yet. It sets the
  product sellable, marks it published to this store's website channel,
  and fills in the name, barcode, price and weight from the Admin API
  record. It then pushes the new snapshot back, and Khao Pad links it by
  SKU (case 2 above), so nothing is duplicated. From then on Tonbab owns
  that product's Tonbab-owned fields. Variants without a SKU are listed
  in Tonbab as "needs SKU" and are not created.
- **Deleted in Khao Pad:** Tonbab gets `product.deleted` and only flags
  its product ("no longer on the website"). It never deletes it.

### "Edit in Tonbab" links

The activate body (base contract §1) may carry
`tonbab.product_url_template`, an `https://` URL containing `{id}`, e.g.
`https://app.tonbab.com/products/{id}/edit`. Khao Pad's product editor
links locked fields to it with `{id}` = the `tonbab_product_id`.
Anything else is stored as `null`. Call activate again to update it.

## 5. Behaviour rules both sides test

1. A Tonbab write to a Khao Pad-owned field is ignored and reported in
   `ignored_fields`.
2. Price is applied only while `priceOwner = tonbab`, and only when the
   VAT basis matches.
3. Title and description are applied only when the product's sync flag
   is on (store default off).
4. Nothing is ever published or deleted by a sync. Hiding uses draft
   plus a flag.
5. `(tonbab_product_id, revision)` is idempotent, and stale revisions
   are skipped.
6. One bad item never fails a batch.
7. Each image is copied once (deduped by id and by sha256).
