-- Promotions v2 part 3: cross-channel single-use codes.
-- The connector holding a redemption's central reservation, so commit and
-- release go to the system that took it (central_status and
-- central_reservation_id exist since 0052).
ALTER TABLE `shop_discount_redemptions` ADD `central_connector_id` text;
--> statement-breakpoint
CREATE INDEX `shop_discount_redemptions_central_idx` ON `shop_discount_redemptions` (`central_status`, `redeemed_at`);
