-- Product sync with a connector (Tonbab): contracts/connectors/product-sync.md.
--
-- Additive only. Three tables:
--
-- connector_products: one row per source product (Tonbab product id).
--   Holds the latest snapshot (for the Import screen and "Update from
--   Tonbab"), the revision last applied (idempotency: lower = stale,
--   equal = replay), the link to a Khao Pad product, the per-product
--   "keep title/description in sync" override (NULL = store default)
--   and lifecycle flags. product_id has no FK on purpose: when a merchant
--   deletes the Khao Pad product the row stays, so later pushes are
--   recognised as "deleted in Khao Pad" and never recreate it. Several
--   source products may feed one Khao Pad product (one SKU per variant).
--
-- connector_variant_links: source variant id -> Khao Pad variant. After
--   the first SKU match the link follows the variant, so a SKU renamed
--   at the source updates the same variant.
--
-- connector_media: source image id (and content hash) -> media row, so
--   each image is copied into R2 once.
--
-- These tables are not in drizzle.config.ts's schema (they live in
-- src/lib/server/connectors/product-sync/schema.ts, like the shop
-- tables), so there is no drizzle/meta snapshot.
CREATE TABLE `connector_products` (
	`connector_id` text NOT NULL,
	`external_id` text NOT NULL,
	`product_id` text,
	`revision` integer DEFAULT 0 NOT NULL,
	`snapshot` text DEFAULT '{}' NOT NULL,
	`sell_online` integer DEFAULT 0 NOT NULL,
	`source_status` text DEFAULT 'active' NOT NULL,
	`sync_title_description` integer,
	`hidden_by_source_at` text,
	`source_deleted_at` text,
	`khaopad_deleted_at` text,
	`warnings` text DEFAULT '[]' NOT NULL,
	`last_error` text,
	`last_error_code` text,
	`received_at` text NOT NULL,
	`synced_at` text,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL,
	PRIMARY KEY(`connector_id`, `external_id`),
	FOREIGN KEY (`connector_id`) REFERENCES `connectors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connector_products_product_idx` ON `connector_products` (`product_id`);
--> statement-breakpoint
CREATE INDEX `connector_products_received_idx` ON `connector_products` (`connector_id`,`received_at`);
--> statement-breakpoint
CREATE TABLE `connector_variant_links` (
	`connector_id` text NOT NULL,
	`external_variant_id` text NOT NULL,
	`external_product_id` text NOT NULL,
	`variant_id` text NOT NULL,
	`missing_at` text,
	`created_at` text NOT NULL,
	PRIMARY KEY(`connector_id`, `external_variant_id`),
	FOREIGN KEY (`connector_id`) REFERENCES `connectors`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`variant_id`) REFERENCES `shop_product_variants`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `connector_variant_links_variant_idx` ON `connector_variant_links` (`variant_id`);
--> statement-breakpoint
CREATE TABLE `connector_media` (
	`connector_id` text NOT NULL,
	`external_id` text NOT NULL,
	`sha256` text,
	`media_id` text NOT NULL,
	`created_at` text NOT NULL,
	PRIMARY KEY(`connector_id`, `external_id`),
	FOREIGN KEY (`connector_id`) REFERENCES `connectors`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `connector_media_sha_idx` ON `connector_media` (`connector_id`,`sha256`);
