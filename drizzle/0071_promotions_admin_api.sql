-- Promotions v2, step 2: what the Admin API discount endpoints need.
-- Additive only.
--
-- 1. shop_discount_codes.status: the promotion's lifecycle as the
--    connector (or the admin) set it: draft | active | paused | ended |
--    archived. NULL on every v1 row, which keeps deriving it from
--    `active` exactly as before. `active` stays the switch checkout
--    reads; it is written as status = 'active'.
-- 2. shipping_json: free-shipping rules ({max_shipping_satang,
--    destinations}); budget_satang: an optional spend cap (reporting
--    only on this site, the connector enforces it).
--    code_set_json: the code-set defaults a connector sent
--    ({kind, shared_code} or {kind, unique: {max_uses_per_code, expiry,
--    bind}}), applied to codes added without their own limit or expiry.
-- 3. shop_discount_redemption_feed: one row per (promotion, order) that
--    ever held a use, with its latest status (reserved | redeemed |
--    released) and updated_at. shop_discount_redemptions keeps counting
--    live uses only (a released use is deleted there, as before), so
--    this table is what GET /discount-redemptions reads: a released
--    use stays visible to a connector polling with updated_since.
--    Existing uses are backfilled.
ALTER TABLE `shop_discount_codes` ADD `status` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `shipping_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `budget_satang` integer;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `code_set_json` text;
--> statement-breakpoint
CREATE TABLE `shop_discount_redemption_feed` (
	`id` text PRIMARY KEY NOT NULL,
	`discount_id` text NOT NULL,
	`order_id` text NOT NULL,
	`redeem_code_id` text,
	`status` text NOT NULL,
	`amount_satang` integer NOT NULL,
	`central_status` text,
	`reason` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_discount_redemption_feed_uq` ON `shop_discount_redemption_feed` (`discount_id`, `order_id`);
--> statement-breakpoint
CREATE INDEX `shop_discount_redemption_feed_updated_idx` ON `shop_discount_redemption_feed` (`updated_at`, `id`);
--> statement-breakpoint
INSERT INTO `shop_discount_redemption_feed`
  (`id`, `discount_id`, `order_id`, `redeem_code_id`, `status`, `amount_satang`, `central_status`, `created_at`, `updated_at`)
  SELECT 'rdm_' || lower(hex(randomblob(8))), `discount_id`, `order_id`, `redeem_code_id`, `status`, `amount_satang`, `central_status`, `redeemed_at`, `redeemed_at`
  FROM `shop_discount_redemptions`;
