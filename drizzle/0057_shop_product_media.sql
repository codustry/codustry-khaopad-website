-- Product gallery: several images per product, in order.
--
-- Until now a product had one `featured_media_id` and each variant one
-- `media_id`. This table holds the ordered gallery. Additive only: the
-- featured column stays and is kept equal to the first gallery image by
-- the service (setProductMedia / setFeaturedMedia), so every existing
-- reader of featured_media_id (cards, JSON-LD, og:image, feeds) keeps
-- working. A product with no rows here falls back to its featured image.
--
-- media_id is a bare text reference, like every other media column in
-- the shop schema: R2 objects and product rows have separate lifecycles.
-- Rows go with their product (ON DELETE CASCADE).
--
-- Shop tables are not in drizzle.config.ts's schema, so this migration
-- has no drizzle/meta snapshot (same as 0013, 0051).
CREATE TABLE `shop_product_media` (
	`product_id` text NOT NULL,
	`media_id` text NOT NULL,
	`position` integer DEFAULT 0 NOT NULL,
	`alt` text,
	PRIMARY KEY(`product_id`, `media_id`),
	FOREIGN KEY (`product_id`) REFERENCES `shop_products`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `shop_product_media_product_position_idx` ON `shop_product_media` (`product_id`,`position`);
--> statement-breakpoint
-- Backfill: every product with a featured image gets it as its first
-- gallery image, so the editor opens on the image the shop already shows.
-- Idempotent.
INSERT OR IGNORE INTO `shop_product_media` (`product_id`, `media_id`, `position`)
SELECT `id`, `featured_media_id`, 0 FROM `shop_products`
WHERE `featured_media_id` IS NOT NULL AND `featured_media_id` != '';
