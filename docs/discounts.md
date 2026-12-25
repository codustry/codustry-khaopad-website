# Discounts

The shop plugin's discounts live in `src/plugins/shop/discount-service.ts`
(I/O) and `src/plugins/shop/totals.ts` (money math). Money is integer
satang.

## Promotions and codes

- **`shop_discount_codes`** is the promotion: kind (`fixed_satang`,
  `percent`, `free_shipping`), value, window, minimum order, total cap
  (`max_redemptions`) and per-customer cap (`max_per_customer`).
  `method` is `code` (the customer types a code) or `automatic`
  (evaluated on every checkout).
- **`shop_discount_redeem_codes`** (0052) holds the codes a customer can
  type. Checkout looks codes up **only** here.
  - A promotion created with one code gets one redeem code with the
    same text. A trigger writes it for every writer (the admin, seed
    scripts, direct SQL), and switching the promotion on or off
    switches its code too.
  - A promotion created with `codeSet: "unique"` has no code of its own.
    Personal codes are added with `addRedeemCodes()` (at most 500 per
    call; one result per item: `created`, `exists`, `code_taken`,
    `invalid`).
  - Automatic and unique-code promotions carry a sentinel in
    `shop_discount_codes.code` (`AUTO-…`, `SET-…`). Sentinels never
    appear in redeem codes, so they can't be typed in. Codes created in
    the admin can't start with `AUTO-` or `SET-`.

## Per-code rules

Each redeem code can carry:

| Column                                            | Rule                                                                                                                                                               |
| ------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `max_uses`                                        | Uses of this code (reserved or redeemed). `NULL` = unlimited, `1` = single use.                                                                                    |
| `expires_at`                                      | Valid while now < `expires_at`. The effective end is the earlier of this and the promotion's `ends_at`.                                                            |
| `customer_id`, `customer_email`, `customer_phone` | Binding. When any is set, the checkout identity must match one of them: the signed-in user id, the email (any case), or the phone (any Thai format, stored E.164). |
| `status`                                          | `active` or `disabled`. A disabled code answers like an unknown one.                                                                                               |

Validation (`validateDiscount`) gives the early, friendly answer:
`NOT_FOUND`, `INACTIVE`, `NOT_STARTED`, `EXPIRED`, `CODE_EXPIRED`,
`NOT_YOUR_CODE`, `SUBTOTAL_TOO_LOW`, `MAX_REDEMPTIONS_HIT`,
`MAX_PER_CUSTOMER_HIT`. A code bound to a customer is accepted while no
identity is known yet (a guest on the cart page) and checked once the
checkout email or phone is known.

The authoritative check is `reserveRedemption()` at order creation: one
`INSERT … SELECT … WHERE` statement checks the promotion's caps and the
code's status, expiry, binding and `max_uses` together. Two checkouts
racing for a single-use code can't both win. The redemption row records
`redeem_code_id` and `customer_phone`.

Per-customer caps key on the signed-in user id, else the lower-case
email, else the E.164 phone (`normalizePhone()` in
`src/lib/shop/phone.ts` accepts `0812345678`, `081-234-5678`,
`+66 81 234 5678`, …).

## Combination

One discount per order: the typed code or the best automatic, whichever
is worth more (a tie goes to the typed code). A free-shipping discount
pays for shipping and allocates nothing to goods lines.

Promotions v2 (stacking, targeting, buy X get Y, gifts) builds on the
columns added in 0052; every existing promotion keeps `engine_version = 1`
and exactly its current behaviour.
