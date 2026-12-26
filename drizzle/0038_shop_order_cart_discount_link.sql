-- Shop correctness: tie each order to its cart and its discount, and let
-- a discount redemption be RESERVED while the order is unpaid.
--
-- 1. shop_orders.cart_id — the cart the order was created from. Payment
--    flips exactly this cart to `ordered` (it used to flip every
--    checkout_started cart with the same email), and the partial UNIQUE
--    index makes "one cart → at most one order" a database guarantee.
--    NULL for orders created before this migration and for orders pushed
--    in by external systems.
-- 2. shop_orders.discount_id — the discount applied at checkout, so the
--    redemption is finalised from the order row itself, by every
--    payment provider, instead of being re-derived from a cart.
-- 3. shop_discount_redemptions.status — 'reserved' while the order is
--    unpaid (counts against max_redemptions / max_per_customer, released
--    if the order is cancelled or expires), 'redeemed' once paid. Every
--    existing row was written at payment, so the default is 'redeemed'.
ALTER TABLE `shop_orders` ADD `cart_id` text;
--> statement-breakpoint
ALTER TABLE `shop_orders` ADD `discount_id` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_orders_cart_id_uq` ON `shop_orders` (`cart_id`) WHERE `cart_id` IS NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_redemptions` ADD `status` text DEFAULT 'redeemed' NOT NULL;
