-- Per-locale SEO for products and collections, plus a per-product
-- "hide from search engines" flag.
--
-- Until now shop_products / shop_collections carried ONE non-localized
-- seo_title / seo_description, so a Thai page could only ever show the
-- same (usually English) override. The columns below move the override
-- onto each localization row. Additive only: the old product- and
-- collection-level columns stay, and readers fall back to them, so
-- writers that still set them (createProduct input, older scripts)
-- keep working for English.
--
-- Backfill: the old shared override moves onto the ENGLISH row only.
-- English is the required, default locale, so that is the language the
-- shared value was almost always written in. Other locales stop
-- inheriting it and use their own title / description, which is the
-- point of the change: a Thai page no longer carries an English SEO
-- title. Readers treat the legacy columns the same way (English
-- fallback only). Idempotent: only NULL targets are filled.
ALTER TABLE `shop_product_localizations` ADD COLUMN `seo_title` text;
--> statement-breakpoint
ALTER TABLE `shop_product_localizations` ADD COLUMN `seo_description` text;
--> statement-breakpoint
ALTER TABLE `shop_collection_localizations` ADD COLUMN `seo_title` text;
--> statement-breakpoint
ALTER TABLE `shop_collection_localizations` ADD COLUMN `seo_description` text;
--> statement-breakpoint
-- 1 = emit <meta name="robots" content="noindex,follow"> on the product
-- page. Default 0 keeps every existing product indexable.
ALTER TABLE `shop_products` ADD COLUMN `noindex` integer DEFAULT 0 NOT NULL;
--> statement-breakpoint
UPDATE `shop_product_localizations`
SET `seo_title` = (SELECT p.`seo_title` FROM `shop_products` AS p WHERE p.`id` = `shop_product_localizations`.`product_id`)
WHERE `seo_title` IS NULL AND `locale` = 'en';
--> statement-breakpoint
UPDATE `shop_product_localizations`
SET `seo_description` = (SELECT p.`seo_description` FROM `shop_products` AS p WHERE p.`id` = `shop_product_localizations`.`product_id`)
WHERE `seo_description` IS NULL AND `locale` = 'en';
--> statement-breakpoint
UPDATE `shop_collection_localizations`
SET `seo_title` = (SELECT c.`seo_title` FROM `shop_collections` AS c WHERE c.`id` = `shop_collection_localizations`.`collection_id`)
WHERE `seo_title` IS NULL AND `locale` = 'en';
--> statement-breakpoint
UPDATE `shop_collection_localizations`
SET `seo_description` = (SELECT c.`seo_description` FROM `shop_collections` AS c WHERE c.`id` = `shop_collection_localizations`.`collection_id`)
WHERE `seo_description` IS NULL AND `locale` = 'en';
