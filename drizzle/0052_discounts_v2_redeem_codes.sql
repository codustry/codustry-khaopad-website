-- Promotions v2, step 1: redeem codes and the v2 promotion columns.
-- Additive only: no NOT NULL is relaxed and no table is rebuilt.
--
-- 1. shop_discount_codes stays THE promotion row (the FK from
--    shop_discount_redemptions, shop_orders.discount_id, the admin API
--    serializer and the finance report keep working). New behaviour
--    lives in nullable or defaulted columns; every existing row keeps
--    exactly its current behaviour (engine_version = 1). `code` stays
--    NOT NULL: automatic rows carry an AUTO-… sentinel (0028) and
--    unique-code promotions carry a SET-… sentinel.
-- 2. shop_discount_redeem_codes: the codes a customer can type, shared
--    or personal. Checkout looks codes up ONLY here, so a sentinel can
--    never be typed in. Per code: a usage limit, an expiry and an
--    optional binding to a customer id, email or E.164 phone.
-- 3. Backfill: every existing typed code becomes a shared redeem code
--    (unlimited per code); an inactive promotion's code is disabled.
--    Two triggers keep it that way for every writer (the admin, seed
--    scripts, direct SQL): a new single-code promotion gets its redeem
--    code in the same statement, and switching a promotion on or off
--    switches its own code with it. Personal codes (code_set_kind set)
--    are managed explicitly and never touched by the triggers.
-- 4. shop_discount_redemptions records which redeem code was used (the
--    per-code cap key), a phone identity for per-customer caps, and the
--    central reservation state used later for cross-channel codes.
ALTER TABLE `shop_discount_codes` ADD `engine_version` integer DEFAULT 1 NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `title` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `title_localizations_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `type` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `discount_class` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `value_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `targets_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `conditions_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `rewards_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `eligibility_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `combines_with_json` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `uses_per_order_limit` integer;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `priority` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `campaign_id` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `code_set_kind` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `code_expiry_days` integer;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `redemption_scope` text DEFAULT 'local' NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `offline_policy` text DEFAULT 'accept' NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `source` text DEFAULT 'local' NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `external_id` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `external_version` integer;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `paused_locally` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
ALTER TABLE `shop_discount_codes` ADD `archived_at` text;
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_discount_codes_source_ext_uq` ON `shop_discount_codes` (`source`, `external_id`) WHERE `external_id` IS NOT NULL;
--> statement-breakpoint
CREATE TABLE `shop_discount_redeem_codes` (
	`id` text PRIMARY KEY NOT NULL,
	`discount_id` text NOT NULL,
	`code` text NOT NULL,
	`max_uses` integer,
	`customer_id` text,
	`customer_email` text,
	`customer_phone` text,
	`expires_at` text,
	`status` text DEFAULT 'active' NOT NULL,
	`disabled_reason` text,
	`batch_id` text,
	`external_ref` text,
	`issued_at` text NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	FOREIGN KEY (`discount_id`) REFERENCES `shop_discount_codes`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_discount_redeem_codes_code_uq` ON `shop_discount_redeem_codes` (`code`);
--> statement-breakpoint
CREATE INDEX `shop_discount_redeem_codes_discount_idx` ON `shop_discount_redeem_codes` (`discount_id`, `status`);
--> statement-breakpoint
CREATE UNIQUE INDEX `shop_discount_redeem_codes_ext_uq` ON `shop_discount_redeem_codes` (`discount_id`, `external_ref`) WHERE `external_ref` IS NOT NULL;
--> statement-breakpoint
INSERT INTO `shop_discount_redeem_codes` (`id`, `discount_id`, `code`, `max_uses`, `status`, `disabled_reason`, `issued_at`, `created_at`, `updated_at`)
  SELECT 'rc_' || `id`, `id`, `code`, NULL,
         CASE WHEN `active` THEN 'active' ELSE 'disabled' END,
         CASE WHEN `active` THEN NULL ELSE 'manual' END,
         `created_at`, `created_at`, `updated_at`
  FROM `shop_discount_codes` WHERE `method` = 'code';
--> statement-breakpoint
CREATE TRIGGER `shop_discount_codes_redeem_code_ai`
AFTER INSERT ON `shop_discount_codes`
WHEN NEW.`method` = 'code' AND NEW.`code_set_kind` IS NULL
BEGIN
  INSERT INTO `shop_discount_redeem_codes` (`id`, `discount_id`, `code`, `max_uses`, `status`, `disabled_reason`, `issued_at`, `created_at`, `updated_at`)
  VALUES ('rc_' || NEW.`id`, NEW.`id`, NEW.`code`, NULL,
          CASE WHEN NEW.`active` THEN 'active' ELSE 'disabled' END,
          CASE WHEN NEW.`active` THEN NULL ELSE 'manual' END,
          NEW.`created_at`, NEW.`created_at`, NEW.`updated_at`);
END;
--> statement-breakpoint
CREATE TRIGGER `shop_discount_codes_redeem_code_au`
AFTER UPDATE OF `active` ON `shop_discount_codes`
WHEN NEW.`method` = 'code' AND NEW.`code_set_kind` IS NULL AND NEW.`active` IS NOT OLD.`active`
BEGIN
  UPDATE `shop_discount_redeem_codes`
  SET `status` = CASE WHEN NEW.`active` THEN 'active' ELSE 'disabled' END,
      `disabled_reason` = CASE WHEN NEW.`active` THEN NULL ELSE 'manual' END,
      `updated_at` = NEW.`updated_at`
  WHERE `discount_id` = NEW.`id` AND `code` = NEW.`code`;
END;
--> statement-breakpoint
ALTER TABLE `shop_discount_redemptions` ADD `redeem_code_id` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_redemptions` ADD `customer_phone` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_redemptions` ADD `central_status` text;
--> statement-breakpoint
ALTER TABLE `shop_discount_redemptions` ADD `central_reservation_id` text;
--> statement-breakpoint
CREATE INDEX `shop_discount_redemptions_code_idx` ON `shop_discount_redemptions` (`redeem_code_id`) WHERE `redeem_code_id` IS NOT NULL;
