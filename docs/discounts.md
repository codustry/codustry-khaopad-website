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

## The promotions engine

Every cart, checkout page, checkout/start and order is priced by one
function, `priceCart()` in `src/plugins/shop/pricing.ts`, so the page
total, the Pay button, the order record and the Admin API order always
agree. It loads the candidates (`promotions/load.ts`), runs the pure
engine (`promotions/engine.ts`), adds or removes gift lines, runs it
again, and hands the per-line allocations to `computeTotals`.

Types (`engine_version = 2`, created in the admin under **Promotion** or
pushed by a connector, see
[`contracts/connectors/promotions.md`](../contracts/connectors/promotions.md)):

| Type                  | Class    | What it does                                                                                                                      |
| --------------------- | -------- | --------------------------------------------------------------------------------------------------------------------------------- |
| `amount_off_products` | product  | Percent (optionally capped) or a fixed amount, on the targeted lines (SKUs, products, a collection; optionally not sale items).   |
| `buy_x_get_y`         | product  | Buy X (units, or an amount) from one set, get Y from another at a percent off (100 = free); repeats up to `uses_per_order_limit`. |
| `gift_with_purchase`  | product  | Adds the gift line at ฿0 net when the condition holds (minimum, or buying from a set); removes it when it stops holding.          |
| `free_gift`           | product  | As above with only a minimum.                                                                                                     |
| `amount_off_order`    | order    | Percent or fixed off everything left after product discounts.                                                                     |
| `spend_tiers`         | order    | The highest tier the goods subtotal reaches.                                                                                      |
| `free_shipping`       | shipping | The shipping quote, when the rate and destination qualify. A COD fee is never discounted.                                         |

Rules:

- **Order of stages:** sale price (the catalogue) → product → order →
  shipping. Each stage works on what the previous left, so an order
  discount never takes a share of money a product discount already
  took, and no line goes below zero.
- **Stacking:** two promotions apply together only if each one's
  `combines_with` allows the other's class (mutual, as Shopify does).
  No `combines_with` (every v1 row) means best of one. At most one
  shipping discount. One product discount per line: the stronger one
  takes the line. Among every compatible set of the 12 best candidates
  the engine picks the largest benefit (money off plus the list value
  of a gift it adds); ties go to more typed codes, then priority, then
  the older promotion, then id.
- **Minimums** are measured on the goods subtotal **before** discounts,
  without gift lines.
- **Rounding:** v2 percents are integer basis points, half up, once per
  discount, then spread over lines by largest remainder. v1 rows keep
  the v1 formula exactly (`engine-parity` tests).
- **Gift lines** (`shop_cart_items.is_gift`) keep their list price and
  carry a 100% allocation, so they net to ฿0 and still hold stock. The
  shopper can remove one (the cart then never re-adds that gift) but
  can't change its quantity. A gift never counts towards a
  free-shipping threshold. A locked cart (checkout started) is never
  changed: a gift it lacks is simply not applied.
- **Codes on a cart:** up to three, in `shop_carts.discount_code`
  separated by spaces. Each shows as applied, or why not
  (`NOT_COMBINABLE`, `BETTER_DISCOUNT_APPLIED`, `GIFT_OUT_OF_STOCK`,
  `FIRST_ORDER_ONLY`, `MAX_CODES`, …).
- **The order** reserves one use per discount with money off, in one
  atomic statement each; if any is full the order is refused and the
  others are released. `shop_order_discounts` holds every applied
  discount in order, `shop_order_item_discounts` the per-line split,
  and `shop_orders.discount_id` the primary one (first typed code, else
  the largest) for v1 readers. `shop_orders.shipping_discount_satang`
  is the shipping part. Payment finalises every use.

Personal codes for a promotion are generated on its page in the admin
(up to 500 at a time, optionally one per email and bound to it) and
downloaded as CSV.

## Combination (v1 rows)

A v1 row combines with nothing: the typed code or the best automatic,
whichever is worth more (a tie goes to the typed code). A free-shipping
discount pays for shipping and allocates nothing to goods lines. The
engine reproduces this exactly for v1 rows.
