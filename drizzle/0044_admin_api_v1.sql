CREATE TABLE `api_idempotency_keys` (
	`api_key_id` text NOT NULL,
	`idempotency_key` text NOT NULL,
	`method` text NOT NULL,
	`path` text NOT NULL,
	`request_hash` text NOT NULL,
	`status` integer NOT NULL,
	`response_body` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`api_key_id`, `idempotency_key`)
);
--> statement-breakpoint
CREATE INDEX `api_idempotency_keys_created_at_idx` ON `api_idempotency_keys` (`created_at`);--> statement-breakpoint
ALTER TABLE `shop_inventory_levels` ADD `updated_at` text;
--> statement-breakpoint
ALTER TABLE `shop_inventory_levels` ADD `observed_at` text;
--> statement-breakpoint
UPDATE `shop_inventory_levels` SET `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `updated_at` IS NULL;
--> statement-breakpoint
CREATE INDEX `shop_inventory_levels_updated_at_idx` ON `shop_inventory_levels` (`updated_at`);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `shop_inventory_levels_touch_ai` AFTER INSERT ON `shop_inventory_levels` BEGIN
  UPDATE `shop_inventory_levels` SET `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `rowid` = NEW.`rowid`;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS `shop_inventory_levels_touch_au` AFTER UPDATE OF `on_hand`, `reserved` ON `shop_inventory_levels` BEGIN
  UPDATE `shop_inventory_levels` SET `updated_at` = strftime('%Y-%m-%dT%H:%M:%fZ', 'now') WHERE `rowid` = NEW.`rowid`;
END;
